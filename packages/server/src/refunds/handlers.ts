import { text } from '../account/handlers';
import { audit, context, slugOf, type Context } from '../admin/context';
import type { AdminDeps } from '../admin/handlers';
import { json, readJsonObject } from '../payments/http';
import { firstName } from '../payments/notifications';
import { isUuid } from '../payments/store';
import {
  cancelRefund,
  checkRefund,
  giveKey,
  markPaid,
  requestKeyAgain,
  retryRefund,
  startRefund,
  switchToPix,
  type Actor,
  type RefundDeps,
  type RefundProblem,
  type RefundResult,
} from './flow';
import { parsePixKey, readPixKey } from './pixKey';
import type { Refund, RefundLine, RefundRoute } from './store';

// The refunds area of the panel (ADR-013): `/api/v1/admin/refund…`. Anyone with a role in the
// edition sees the list; only an Administrador or an owner of the site acts, and only they
// ever see a Pix key. The one handler without a login is the form where the person gives the key.

type Handler = (request: Request, deps: AdminDeps) => Promise<Response>;

const STATUS: Record<RefundProblem, number> = {
  refund_not_found: 404,
  nothing_to_refund: 409,
  already_refunded: 409,
  refund_exists: 409,
  route_not_allowed: 400,
  mercado_pago_unavailable: 503,
  wrong_step: 409,
  invalid_pix_key: 400,
  reason_required: 400,
  payment_update_failed: 502,
};

/** Refunds are off in this deployment: the area does not exist. */
const off = () => json(404, { error: 'not_found' });

/** A refund as the panel shows it. The Pix key only goes to who can pay it. */
function viewRefund(refund: Refund | RefundLine, canAct: boolean, names: Map<string, string>) {
  const name = (id: string | null) => (id ? (names.get(id) ?? null) : null);
  return {
    id: refund.id,
    registrationId: refund.preRegistrationId,
    ...('fullName' in refund
      ? { fullName: refund.fullName, email: refund.email, paidAt: refund.paidAt, paidWith: refund.paidWith }
      : {}),
    route: refund.route,
    status: refund.status,
    amountCents: refund.amountCents,
    reason: refund.reason,
    createdAt: refund.createdAt,
    /** False when nobody asked it in the panel: it was made at Mercado Pago. */
    askedInPanel: refund.requestedBy !== null,
    requestedBy: name(refund.requestedBy),
    attempts: refund.attempts,
    mpError: refund.mpError,
    keyGivenAt: refund.keyGivenAt,
    /** Null when the person gave the key on the form. */
    keyGivenBy: name(refund.keyGivenBy),
    ...(canAct ? { pixKey: parsePixKey(refund.pixKey) } : {}),
    doneAt: refund.doneAt,
    doneBy: name(refund.doneBy),
    doneNote: refund.doneNote,
    cancelledAt: refund.cancelledAt,
    cancelledBy: name(refund.cancelledBy),
    cancelReason: refund.cancelReason,
  };
}

/** The names of the people a refund mentions, by account id. */
async function namesOf(deps: AdminDeps): Promise<Map<string, string>> {
  return new Map((await deps.store.listAccounts()).map((a) => [a.id, a.fullName || a.email]));
}

async function actor(deps: AdminDeps, ctx: Context): Promise<Actor> {
  const account = await deps.store.findAccount(ctx.user.id);
  return { id: ctx.user.id, name: account?.fullName || ctx.user.email };
}

async function refunds(request: Request, deps: AdminDeps): Promise<Response> {
  if (!deps.refunds) return off();
  const ctx = await context(request, deps, slugOf(request));
  if ('response' in ctx) return ctx.response;
  const canAct = ctx.role === 'ADMIN';
  const [lines, names] = await Promise.all([deps.refunds.refunds.listRefunds(ctx.event.id), namesOf(deps)]);
  return json(200, {
    role: ctx.role,
    canAct,
    /** Whether Mercado Pago is set up here; without it only the Pix route works. */
    mercadoPago: Boolean(deps.refunds.accessToken),
    refunds: lines.map((line) => viewRefund(line, canAct, names)),
  });
}

/** Answers with the refund as it is now, or with the reason nothing was done. */
async function answer(result: RefundResult, deps: AdminDeps, status = 200): Promise<Response> {
  if ('problem' in result) return json(STATUS[result.problem], { error: result.problem });
  return json(status, { refund: viewRefund(result.refund, true, await namesOf(deps)) });
}

async function refundStart(request: Request, deps: AdminDeps): Promise<Response> {
  if (!deps.refunds) return off();
  const body = await readJsonObject(request);
  const ctx = await context(request, deps, body.eventSlug, 'ADMIN');
  if ('response' in ctx) return ctx.response;
  const registration = await deps.store.findRegistration(text(body.id, 40));
  if (!registration || registration.eventId !== ctx.event.id || registration.deletedAt) {
    return json(404, { error: 'registration_not_found' });
  }
  const route: RefundRoute | undefined = body.route === 'PIX_TRANSFER' ? 'PIX_TRANSFER' : body.route === 'MERCADO_PAGO' ? 'MERCADO_PAGO' : undefined;
  if (!route) return json(400, { error: 'route_not_allowed' });
  const reason = text(body.reason, 300);
  const result = await startRefund({ registrationId: registration.id, reason, route, by: await actor(deps, ctx) }, deps.refunds);
  if ('refund' in result) {
    await audit(deps, ctx, 'refund.start', 'refund', result.refund.id, {
      registrationId: registration.id,
      route,
      reason,
      amountCents: result.refund.amountCents,
      status: result.refund.status,
      mpError: result.refund.mpError,
    });
  }
  return answer(result, deps, 201);
}

/** A step on a refund that already exists: the same checks for all of them, then the step itself. */
function step(
  action: string,
  run: (refundId: string, ctx: Context, body: Record<string, unknown>, by: Actor, refunds: RefundDeps) => Promise<RefundResult>,
  meta: (body: Record<string, unknown>) => Record<string, unknown> = () => ({}),
): Handler {
  return async (request, deps) => {
    if (!deps.refunds) return off();
    const body = await readJsonObject(request);
    const ctx = await context(request, deps, body.eventSlug, 'ADMIN');
    if ('response' in ctx) return ctx.response;
    const refundId = text(body.refundId, 40);
    if (!isUuid(refundId)) return json(404, { error: 'refund_not_found' });
    const result = await run(refundId, ctx, body, await actor(deps, ctx), deps.refunds);
    if ('refund' in result) {
      await audit(deps, ctx, action, 'refund', result.refund.id, {
        ...meta(body),
        status: result.refund.status,
        route: result.refund.route,
        mpError: result.refund.mpError,
      });
    }
    return answer(result, deps);
  };
}

const refundCheck = step('refund.check', (id, ctx, _body, _by, refunds) => checkRefund(id, ctx.event.id, refunds));
const refundRetry = step('refund.retry', (id, ctx, _body, by, refunds) => retryRefund(id, ctx.event.id, by, refunds));
const refundSwitch = step('refund.switch_to_pix', (id, ctx, _body, by, refunds) => switchToPix(id, ctx.event.id, by, refunds));
const refundKeyRequest = step('refund.key_request', (id, ctx, _body, by, refunds) => requestKeyAgain(id, ctx.event.id, by, refunds));
const refundPaid = step(
  'refund.paid',
  (id, ctx, body, by, refunds) => markPaid(id, ctx.event.id, text(body.note, 300), by, refunds),
  (body) => ({ note: text(body.note, 300) }),
);
const refundCancel = step(
  'refund.cancel',
  (id, ctx, body, by, refunds) => cancelRefund(id, ctx.event.id, text(body.reason, 300), by, refunds),
  (body) => ({ reason: text(body.reason, 300) }),
);
/** An administrator types the key the person gave them some other way. The key never goes to the audit line. */
const refundKeySet = step('refund.key_set', async (id, ctx, body, by, refunds) => {
  const refund = await refunds.refunds.findRefund(id);
  if (!refund || refund.eventId !== ctx.event.id) return { problem: 'refund_not_found' };
  if (refund.route !== 'PIX_TRANSFER') return { problem: 'wrong_step' };
  const key = readPixKey(body.type, body.key);
  if (!key) return { problem: 'invalid_pix_key' };
  return giveKey(refund, key, by, refunds);
});

// ───────────────────────────── The person's form (no login) ─────────────────────────────

/**
 * What the form of the Pix key shows and accepts. The link in the e-mail carries a token
 * nobody can guess, and that is all it takes: many registrations have no account. The answer
 * never carries the key, the e-mail or the document; only a first name and the amount.
 */
async function refundKey(request: Request, deps: AdminDeps): Promise<Response> {
  if (!deps.refunds) return off();
  const posting = request.method.toUpperCase() === 'POST';
  const body = posting ? await readJsonObject(request) : {};
  const token = posting ? text(body.token, 40) : (new URL(request.url).searchParams.get('token') ?? '');
  if (!isUuid(token)) return json(404, { error: 'refund_not_found' });
  const refund = await deps.refunds.refunds.findRefundByKeyToken(token);
  // A refund that is over has no token any more, so an old link is simply not found.
  if (!refund || refund.route !== 'PIX_TRANSFER' || (refund.status !== 'AWAITING_KEY' && refund.status !== 'KEY_RECEIVED')) {
    return json(404, { error: 'refund_not_found' });
  }
  const person = await deps.refunds.refunds.findPerson(refund.preRegistrationId);
  if (!person) return json(404, { error: 'refund_not_found' });
  const view = (current: Refund) => ({
    eventName: person.eventName,
    firstName: firstName(person.fullName),
    amountCents: current.amountCents,
    /** Whether a key is already here; the key itself is never sent back. */
    received: current.status === 'KEY_RECEIVED',
  });
  if (!posting) return json(200, view(refund));
  const key = readPixKey(body.type, body.key);
  if (!key) return json(400, { error: 'invalid_pix_key' });
  const result = await giveKey(refund, key, null, deps.refunds);
  if ('problem' in result) return json(STATUS[result.problem], { error: result.problem });
  return json(200, view(result.refund));
}

export const REFUND_ROUTES: Record<string, Partial<Record<string, Handler>>> = {
  refunds: { GET: refunds },
  'refund-start': { POST: refundStart },
  'refund-check': { POST: refundCheck },
  'refund-retry': { POST: refundRetry },
  'refund-switch': { POST: refundSwitch },
  'refund-key-request': { POST: refundKeyRequest },
  'refund-key-set': { POST: refundKeySet },
  'refund-paid': { POST: refundPaid },
  'refund-cancel': { POST: refundCancel },
  'refund-key': { GET: refundKey, POST: refundKey },
};
