import { randomUUID } from 'node:crypto';
import { notifyUsers, sendThroughOutbox, type OutboxDeps, type OutboxMail } from '../core/outbox';
import type { Log } from '../payments/http';
import { MercadoPagoError, fetchOrder, refundOrder, type MercadoPagoOrder } from '../payments/mercadoPago';
import { audienceFor, firstName, formatAmount } from '../payments/notifications';
import type { Payment, PaymentStore } from '../payments/store';
import { applyOrderToPayment, type PaymentNotifier } from '../payments/sync';
import {
  refusalText,
  renderPersonRefundEmail,
  renderStaffRefundEmail,
  type PersonRefundKind,
  type StaffRefundKind,
} from './emails';
import { storePixKey, type PixKey } from './pixKey';
import {
  RefundExistsError,
  type Refund,
  type RefundPerson,
  type RefundRoute,
  type RefundStatus,
  type RefundStore,
} from './store';

/**
 * Refunds of paid registrations (ADR-013). Every step is one function here; the panel's
 * handlers, the form of the Pix key, the webhook and the background job all go through them,
 * so a refund moves the same way whoever moves it.
 */
export interface RefundDeps extends OutboxDeps {
  refunds: RefundStore;
  payments: PaymentStore;
  siteUrl: string;
  /** Absent where Mercado Pago is not set up: then only the Pix route works. */
  accessToken?: string;
  fetch: typeof fetch;
  now: () => Date;
  log: Log;
}

/** What is written as the reason of a refund nobody asked in the panel. */
export const SEEN_AT_MERCADO_PAGO = 'Reembolso feito diretamente no Mercado Pago';
export const REASON_MIN = 5;
/** A refund asked of Mercado Pago is looked at again after this long without news. */
export const RECHECK_AFTER_MS = 10 * 60 * 1000;

export type RefundProblem =
  | 'refund_not_found'
  | 'nothing_to_refund'
  | 'already_refunded'
  | 'refund_exists'
  | 'route_not_allowed'
  | 'mercado_pago_unavailable'
  | 'wrong_step'
  | 'invalid_pix_key'
  | 'reason_required'
  | 'payment_update_failed';

export type RefundResult = { refund: Refund } | { problem: RefundProblem };

/** Who did a step in the panel. */
export interface Actor {
  id: string;
  name: string;
}

const site = (deps: RefundDeps) => deps.siteUrl.replace(/\/+$/, '');
const panelUrl = (deps: RefundDeps, person: RefundPerson) => `${site(deps)}/${encodeURIComponent(person.eventSlug)}/painel/reembolsos`;
const statusUrl = (deps: RefundDeps, person: RefundPerson, refund: Refund) =>
  `${site(deps)}/${encodeURIComponent(person.eventSlug)}/inscricoes/pagamento?p=${refund.paymentId}`;
export const keyUrl = (siteUrl: string, eventSlug: string, token: string) =>
  `${siteUrl.replace(/\/+$/, '')}/${encodeURIComponent(eventSlug)}/reembolso/chave?t=${token}`;

// ───────────────────────────── Notices ─────────────────────────────

interface NoticeExtra {
  by?: Actor | null;
  refusal?: { text: string; code: string };
  seenAtMercadoPago?: boolean;
  reason?: string;
  /** Tells apart two notices of the same kind for the same refund (a second refusal, a second request). */
  round?: string;
}

/** E-mail and notice in the site to everyone who can act on refunds. Never throws. */
async function tellStaff(kind: StaffRefundKind, refund: Refund, person: RefundPerson, deps: RefundDeps, extra: NoticeExtra = {}): Promise<void> {
  try {
    // A refund of a test registration stays among test accounts (#255).
    const staff = audienceFor([person.email], await deps.refunds.listStaff(refund.eventId));
    if (staff.length === 0) return;
    const paidWith = await deps.refunds.paidWithOf(refund.paymentId);
    const amount = formatAmount(refund.amountCents, 'pt-BR');
    const round = extra.round ? `:${extra.round}` : '';
    const mails: OutboxMail[] = staff.map((s) => ({
      to: s.email,
      dedupeKey: `refund:${refund.id}:staff:${kind}${round}:${s.userId}`,
      ...renderStaffRefundEmail(kind, {
        firstName: firstName(s.fullName),
        eventName: person.eventName,
        personName: person.fullName,
        amount,
        paidWith,
        byName: extra.by?.name ?? '',
        refusal: extra.refusal,
        seenAtMercadoPago: extra.seenAtMercadoPago,
        reason: extra.reason,
        panelUrl: panelUrl(deps, person),
      }),
    }));
    await sendThroughOutbox(mails, deps, deps.now());
    await notifyUsers(
      staff.map((s) => ({
        userId: s.userId,
        eventId: refund.eventId,
        kind: `organiser.refund.${kind}`,
        data: { fullName: person.fullName, amount },
      })),
      deps,
    );
  } catch (error) {
    deps.log('refund_staff_notice_failed', { refundId: refund.id, kind, error: error instanceof Error ? error.name : 'unknown' });
  }
}

/** E-mail to the person, and the notice in the site when the registration has an account. Never throws. */
async function tellPerson(kind: PersonRefundKind, refund: Refund, person: RefundPerson, deps: RefundDeps, round = ''): Promise<void> {
  try {
    const paidWith = await deps.refunds.paidWithOf(refund.paymentId);
    const amount = formatAmount(refund.amountCents, person.locale);
    const mail = renderPersonRefundEmail(kind, person.locale, {
      firstName: firstName(person.fullName),
      eventName: person.eventName,
      amount,
      paidWith,
      statusUrl: statusUrl(deps, person, refund),
      keyUrl: refund.keyToken ? keyUrl(deps.siteUrl, person.eventSlug, refund.keyToken) : statusUrl(deps, person, refund),
    });
    await sendThroughOutbox(
      [{ to: person.email, dedupeKey: `refund:${refund.id}:person:${kind}${round ? `:${round}` : ''}`, ...mail }],
      deps,
      deps.now(),
    );
    if (person.userId) {
      await notifyUsers([{ userId: person.userId, eventId: refund.eventId, kind: `refund.${kind}`, data: { amount } }], deps);
    }
  } catch (error) {
    deps.log('refund_person_notice_failed', { refundId: refund.id, kind, error: error instanceof Error ? error.name : 'unknown' });
  }
}

// ───────────────────────────── Mercado Pago confirms ─────────────────────────────

/**
 * A payment became refunded at Mercado Pago: the refund that was asked is done, or, when
 * nobody asked one in the panel, it is recorded now. Whatever route the refund was on, the
 * money went back through Mercado Pago, so a Pix key that was waiting is erased.
 * Safe to call more than once: only the call that closes the refund sends the notices.
 */
export async function settleAtMercadoPago(payment: Payment, deps: RefundDeps): Promise<Refund | null> {
  const now = deps.now();
  const standing = await deps.refunds.findStandingRefund(payment.id);
  let refund: Refund | null;
  let seen = false;
  if (!standing) {
    try {
      refund = await deps.refunds.insertRefund(
        {
          eventId: payment.eventId,
          preRegistrationId: payment.preRegistrationId,
          paymentId: payment.id,
          route: 'MERCADO_PAGO',
          status: 'DONE',
          amountCents: payment.amountCents,
          reason: SEEN_AT_MERCADO_PAGO,
          requestedBy: null,
          doneAt: now.toISOString(),
        },
        now,
      );
      seen = true;
    } catch (error) {
      // Another reading of the same order recorded it first.
      if (error instanceof RefundExistsError) return null;
      throw error;
    }
  } else if (standing.status === 'DONE') {
    return null;
  } else {
    refund = await deps.refunds.patchRefund(
      standing.id,
      ['PROCESSING', 'FAILED', 'AWAITING_KEY', 'KEY_RECEIVED'],
      { status: 'DONE', route: 'MERCADO_PAGO', doneAt: now.toISOString(), doneBy: null, mpError: null, pixKey: null, keyToken: null },
      now,
    );
    if (!refund) return null;
  }
  deps.log('refund_done', { refundId: refund.id, route: 'MERCADO_PAGO', seenAtMercadoPago: seen });
  const person = await deps.refunds.findPerson(refund.preRegistrationId);
  if (person) {
    await tellPerson('done', refund, person, deps);
    await tellStaff('done', refund, person, deps, { seenAtMercadoPago: seen });
  }
  return refund;
}

/**
 * For the webhook and the background job: after the payment e-mails, close the refund of a
 * payment that just became refunded. Never throws, like every notifier.
 */
export function withRefundWatch(deps: RefundDeps, inner?: PaymentNotifier): PaymentNotifier {
  return async (payment, previous, previousDetail) => {
    if (inner) await inner(payment, previous, previousDetail);
    if (payment.status !== 'REFUNDED' || previous === 'REFUNDED') return;
    try {
      await settleAtMercadoPago(payment, deps);
    } catch (error) {
      deps.log('refund_settle_failed', { paymentId: payment.id, error: error instanceof Error ? error.name : 'unknown' });
    }
  };
}

/** Copies an order just read from Mercado Pago onto the payment, and closes the refund when it is refunded. */
async function applyOrder(payment: Payment, order: MercadoPagoOrder, deps: RefundDeps): Promise<Payment> {
  const updated = await applyOrderToPayment(payment, order, deps.payments, deps.now());
  if (updated.status === 'REFUNDED' && payment.status !== 'REFUNDED') await settleAtMercadoPago(updated, deps);
  return updated;
}

// ───────────────────────────── Asking Mercado Pago ─────────────────────────────

/** Codes that mean "Mercado Pago already has this refund": read the order, do not call it a refusal. */
const ALREADY = new Set(['order_already_refunded', 'order_refund_already_in_process']);

/**
 * One call to Mercado Pago for a refund in PROCESSING. Three outcomes: confirmed (the refund
 * is done), refused for good (FAILED, with the code), or no clear answer (it stays in
 * PROCESSING, and the next call uses the same idempotency key, so it can never refund twice).
 */
async function askMercadoPago(refund: Refund, payment: Payment, person: RefundPerson, by: Actor, deps: RefundDeps): Promise<Refund> {
  const { accessToken } = deps;
  const now = deps.now();
  if (!accessToken || !payment.mpOrderId) throw new Error('refund_without_order');
  const fresh = async () => (await deps.refunds.findRefund(refund.id)) ?? refund;
  const round = String(refund.attempts);
  try {
    const order = await refundOrder(payment.mpOrderId, accessToken, `refund-${refund.id}-${refund.attempts}`, deps.fetch);
    const mpRefundId = order.transactions?.refunds?.[0]?.id ?? null;
    // A notification can close the refund before this line runs; the id is kept either way.
    await deps.refunds.patchRefund(refund.id, ['PROCESSING', 'DONE'], { mpRefundId, mpError: null }, now);
    const updated = await applyOrder(payment, order, deps);
    // Accepted and not finished yet: say so once, and let the webhook or the job close it.
    if (updated.status !== 'REFUNDED') await tellStaff('started', refund, person, deps, { by, round });
    return fresh();
  } catch (error) {
    const mp = error instanceof MercadoPagoError ? error : null;
    if (mp?.code && ALREADY.has(mp.code)) {
      try {
        await applyOrder(payment, await fetchOrder(payment.mpOrderId, accessToken, deps.fetch), deps);
      } catch {
        deps.log('refund_lookup_failed', { refundId: refund.id });
      }
      return fresh();
    }
    // A refusal is a 4xx that is not "wait and try again": nothing was refunded.
    const refused = mp !== null && mp.status >= 400 && mp.status < 500 && mp.status !== 408 && mp.status !== 429;
    if (refused) {
      const code = mp.code ?? `http_${mp.status}`;
      const failed = await deps.refunds.patchRefund(refund.id, ['PROCESSING'], { status: 'FAILED', mpError: code, attempts: refund.attempts + 1 }, now);
      deps.log('refund_refused', { refundId: refund.id, code });
      if (failed) await tellStaff('failed', failed, person, deps, { by, refusal: { text: refusalText(code), code }, round });
      return failed ?? fresh();
    }
    // No answer, or an error on their side: we do not know whether the money moved.
    deps.log('refund_no_answer', { refundId: refund.id, status: mp?.status ?? 0 });
    const waiting = await deps.refunds.patchRefund(refund.id, ['PROCESSING'], { mpError: 'no_answer' }, now);
    if (waiting && refund.mpError !== 'no_answer') await tellStaff('noAnswer', waiting, person, deps, { by, round });
    return waiting ?? fresh();
  }
}

/** Sends the person the link of the form for the Pix key, and tells the organisers it was asked. */
async function askForKey(refund: Refund, person: RefundPerson, by: Actor, deps: RefundDeps, again: boolean): Promise<void> {
  const round = again ? String(deps.now().getTime()) : '';
  await tellPerson('keyRequest', refund, person, deps, round);
  if (!again) await tellStaff('keyRequested', refund, person, deps, { by });
}

// ───────────────────────────── Steps taken in the panel ─────────────────────────────

/**
 * Starts the refund of the paid payment of a registration. Through Mercado Pago by default;
 * a boleto can go straight to the Pix route, because its refund at Mercado Pago lands in a
 * Mercado Pago account the person may not have.
 */
export async function startRefund(
  input: { registrationId: string; reason: string; route: RefundRoute; by: Actor },
  deps: RefundDeps,
): Promise<RefundResult> {
  const now = deps.now();
  if (input.reason.length < REASON_MIN) return { problem: 'reason_required' };
  const payments = await deps.payments.listPayments(input.registrationId);
  const paid = payments.find((p) => p.status === 'APPROVED');
  if (!paid) return { problem: payments.some((p) => p.status === 'REFUNDED') ? 'already_refunded' : 'nothing_to_refund' };
  const person = await deps.refunds.findPerson(input.registrationId);
  if (!person) return { problem: 'nothing_to_refund' };

  if (input.route === 'PIX_TRANSFER') {
    if ((await deps.refunds.paidWithOf(paid.id)) !== 'boleto') return { problem: 'route_not_allowed' };
  } else if (!deps.accessToken || !paid.mpOrderId) {
    return { problem: 'mercado_pago_unavailable' };
  }

  let refund: Refund;
  try {
    refund = await deps.refunds.insertRefund(
      {
        eventId: paid.eventId,
        preRegistrationId: paid.preRegistrationId,
        paymentId: paid.id,
        route: input.route,
        status: input.route === 'PIX_TRANSFER' ? 'AWAITING_KEY' : 'PROCESSING',
        amountCents: paid.amountCents,
        reason: input.reason,
        requestedBy: input.by.id,
        keyToken: input.route === 'PIX_TRANSFER' ? randomUUID() : null,
      },
      now,
    );
  } catch (error) {
    if (error instanceof RefundExistsError) return { problem: 'refund_exists' };
    throw error;
  }
  deps.log('refund_started', { refundId: refund.id, route: refund.route });

  if (refund.route === 'PIX_TRANSFER') {
    await askForKey(refund, person, input.by, deps, false);
    return { refund };
  }
  return { refund: await askMercadoPago(refund, paid, person, input.by, deps) };
}

/** The refund with what every later step needs, or the reason it cannot go on. */
async function load(refundId: string, eventId: string, deps: RefundDeps) {
  const refund = await deps.refunds.findRefund(refundId);
  if (!refund || refund.eventId !== eventId) return null;
  const [payment, person] = await Promise.all([deps.payments.findPaymentById(refund.paymentId), deps.refunds.findPerson(refund.preRegistrationId)]);
  return payment && person ? { refund, payment, person } : null;
}

/** Reads the order at Mercado Pago again: the refund closes if it went through. Changes nothing otherwise. */
export async function checkRefund(refundId: string, eventId: string, deps: RefundDeps): Promise<RefundResult> {
  const found = await load(refundId, eventId, deps);
  if (!found) return { problem: 'refund_not_found' };
  const { refund, payment } = found;
  if (refund.status === 'DONE' || refund.status === 'CANCELLED') return { refund };
  if (!deps.accessToken || !payment.mpOrderId) return { problem: 'mercado_pago_unavailable' };
  await applyOrder(payment, await fetchOrder(payment.mpOrderId, deps.accessToken, deps.fetch), deps);
  // Seen now: the background job leaves it alone for a while.
  const touched = await deps.refunds.patchRefund(refund.id, ['PROCESSING'], {}, deps.now());
  return { refund: touched ?? (await deps.refunds.findRefund(refund.id)) ?? refund };
}

/**
 * Asks Mercado Pago again. After a refusal it is a new attempt; with no answer yet it is the
 * same request sent again, which Mercado Pago answers without refunding twice.
 */
export async function retryRefund(refundId: string, eventId: string, by: Actor, deps: RefundDeps): Promise<RefundResult> {
  const found = await load(refundId, eventId, deps);
  if (!found) return { problem: 'refund_not_found' };
  const { payment, person } = found;
  let { refund } = found;
  if (refund.route !== 'MERCADO_PAGO' || (refund.status !== 'FAILED' && refund.status !== 'PROCESSING')) return { problem: 'wrong_step' };
  if (!deps.accessToken || !payment.mpOrderId) return { problem: 'mercado_pago_unavailable' };
  if (refund.status === 'FAILED') {
    const reopened = await deps.refunds.patchRefund(refund.id, ['FAILED'], { status: 'PROCESSING', mpError: null }, deps.now());
    if (!reopened) return { problem: 'wrong_step' };
    refund = reopened;
  }
  return { refund: await askMercadoPago(refund, payment, person, by, deps) };
}

/**
 * After a refusal of Mercado Pago: pay the person by Pix instead. Only from a refusal, when it
 * is certain that Mercado Pago moved no money, and the order is read once more to be sure.
 */
export async function switchToPix(refundId: string, eventId: string, by: Actor, deps: RefundDeps): Promise<RefundResult> {
  const found = await load(refundId, eventId, deps);
  if (!found) return { problem: 'refund_not_found' };
  const { refund, payment, person } = found;
  if (refund.status !== 'FAILED') return { problem: 'wrong_step' };
  if (deps.accessToken && payment.mpOrderId) {
    try {
      const updated = await applyOrder(payment, await fetchOrder(payment.mpOrderId, deps.accessToken, deps.fetch), deps);
      if (updated.status === 'REFUNDED') return { problem: 'already_refunded' };
    } catch {
      // Mercado Pago does not answer: without knowing where the money is, nothing changes.
      return { problem: 'mercado_pago_unavailable' };
    }
  }
  const switched = await deps.refunds.patchRefund(
    refund.id,
    ['FAILED'],
    { status: 'AWAITING_KEY', route: 'PIX_TRANSFER', keyToken: randomUUID() },
    deps.now(),
  );
  if (!switched) return { problem: 'wrong_step' };
  deps.log('refund_switched_to_pix', { refundId: refund.id });
  await askForKey(switched, person, by, deps, false);
  return { refund: switched };
}

/** Sends the request for the Pix key again, to someone who has not answered. */
export async function requestKeyAgain(refundId: string, eventId: string, by: Actor, deps: RefundDeps): Promise<RefundResult> {
  const found = await load(refundId, eventId, deps);
  if (!found) return { problem: 'refund_not_found' };
  if (found.refund.status !== 'AWAITING_KEY' || !found.refund.keyToken) return { problem: 'wrong_step' };
  await askForKey(found.refund, found.person, by, deps, true);
  return { refund: found.refund };
}

/**
 * Records the Pix key: given by the person on the form (`by` null) or typed by an
 * administrator for them. It can be corrected for as long as the refund was not paid.
 */
export async function giveKey(refund: Refund, key: PixKey, by: Actor | null, deps: RefundDeps): Promise<RefundResult> {
  const now = deps.now();
  const first = refund.status === 'AWAITING_KEY';
  const updated = await deps.refunds.patchRefund(
    refund.id,
    ['AWAITING_KEY', 'KEY_RECEIVED'],
    { status: 'KEY_RECEIVED', pixKey: storePixKey(key), keyGivenAt: now.toISOString(), keyGivenBy: by?.id ?? null },
    now,
  );
  if (!updated) return { problem: 'wrong_step' };
  deps.log('refund_key_received', { refundId: refund.id, by: by ? 'staff' : 'person', corrected: !first });
  const person = await deps.refunds.findPerson(refund.preRegistrationId);
  if (person) {
    const round = first ? '' : String(now.getTime());
    // The person is told their key arrived only when they gave it themselves.
    if (!by) await tellPerson('keyReceived', updated, person, deps, round);
    await tellStaff('keyReceived', updated, person, deps, { by, round });
  }
  return { refund: updated };
}

/**
 * The administrator made the Pix: the refund is done, the payment reads as refunded and the
 * key is erased. The payment is written before the key goes, so a failure in between leaves
 * the refund where it was, to be marked again.
 */
export async function markPaid(refundId: string, eventId: string, note: string, by: Actor, deps: RefundDeps): Promise<RefundResult> {
  const now = deps.now();
  if (note.length < REASON_MIN) return { problem: 'reason_required' };
  const found = await load(refundId, eventId, deps);
  if (!found) return { problem: 'refund_not_found' };
  const { refund, payment, person } = found;
  if (refund.status !== 'KEY_RECEIVED' || refund.route !== 'PIX_TRANSFER') return { problem: 'wrong_step' };
  const done = await deps.refunds.patchRefund(
    refund.id,
    ['KEY_RECEIVED'],
    { status: 'DONE', doneAt: now.toISOString(), doneBy: by.id, doneNote: note },
    now,
  );
  if (!done) return { problem: 'wrong_step' };
  try {
    await deps.payments.updatePayment(payment.id, { status: 'REFUNDED' });
  } catch (error) {
    deps.log('refund_payment_update_failed', { refundId: refund.id, error: error instanceof Error ? error.name : 'unknown' });
    await deps.refunds
      .patchRefund(refund.id, ['DONE'], { status: 'KEY_RECEIVED', doneAt: null, doneBy: null, doneNote: null }, now)
      .catch(() => undefined);
    return { problem: 'payment_update_failed' };
  }
  // From here the refund stands. A key that cannot be erased now is erased by the background job.
  const erased = await deps.refunds.patchRefund(refund.id, ['DONE'], { pixKey: null, keyToken: null }, now).catch(() => null);
  const final = erased ?? done;
  deps.log('refund_done', { refundId: refund.id, route: 'PIX_TRANSFER' });
  await tellPerson('paid', final, person, deps);
  await tellStaff('paid', final, person, deps, { by });
  return { refund: final };
}

/** Gives up a refund while no money has moved. Never one that Mercado Pago may still be processing. */
export async function cancelRefund(refundId: string, eventId: string, reason: string, by: Actor, deps: RefundDeps): Promise<RefundResult> {
  const now = deps.now();
  if (reason.length < REASON_MIN) return { problem: 'reason_required' };
  const found = await load(refundId, eventId, deps);
  if (!found) return { problem: 'refund_not_found' };
  const { refund, person } = found;
  const from: RefundStatus[] = ['FAILED', 'AWAITING_KEY', 'KEY_RECEIVED'];
  if (!from.includes(refund.status)) return { problem: 'wrong_step' };
  const cancelled = await deps.refunds.patchRefund(
    refund.id,
    from,
    { status: 'CANCELLED', cancelledAt: now.toISOString(), cancelledBy: by.id, cancelReason: reason, pixKey: null, keyToken: null },
    now,
  );
  if (!cancelled) return { problem: 'wrong_step' };
  deps.log('refund_cancelled', { refundId: refund.id });
  // The person only knew about it if they were asked for a key.
  if (refund.route === 'PIX_TRANSFER') await tellPerson('cancelled', { ...cancelled, keyToken: null }, person, deps);
  await tellStaff('cancelled', cancelled, person, deps, { by, reason });
  return { refund: cancelled };
}

// ───────────────────────────── Background job ─────────────────────────────

export interface RefundSweep {
  checked: number;
  done: number;
  erased: number;
}

/**
 * What the scheduled job does for refunds: look again at the ones Mercado Pago has not
 * confirmed, and erase any Pix key left on a refund that is over.
 */
export async function sweepRefunds(deps: RefundDeps, now: Date, limit = 10): Promise<RefundSweep> {
  const result: RefundSweep = { checked: 0, done: 0, erased: 0 };
  if (deps.accessToken) {
    for (const refund of await deps.refunds.listProcessing(new Date(now.getTime() - RECHECK_AFTER_MS), limit)) {
      result.checked += 1;
      try {
        const payment = await deps.payments.findPaymentById(refund.paymentId);
        if (!payment?.mpOrderId) continue;
        const updated = await applyOrder(payment, await fetchOrder(payment.mpOrderId, deps.accessToken, deps.fetch), deps);
        if (updated.status === 'REFUNDED') result.done += 1;
        else await deps.refunds.patchRefund(refund.id, ['PROCESSING'], {}, now);
      } catch {
        deps.log('refund_recheck_failed', { refundId: refund.id });
      }
    }
  }
  result.erased = await deps.refunds.eraseLeftoverKeys(now);
  return result;
}
