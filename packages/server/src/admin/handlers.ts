import { isEmail, isWeakPassword, text } from '../account/handlers';
import type { AuthGateway } from '../account/auth';
import { emailConfirmUrl, newEmailConfirmToken } from '../account/emailConfirm';
import { maskEmail, renderAccountEmail } from '../account/emails';
import { deliverWithin, notifyUsers, sendThroughOutbox, type OutboxDeps, type OutboxMail } from '../core/outbox';
import { emailLocale, layoutEmail } from '../payments/emailTemplates';
import { json, readJsonObject, type Log } from '../payments/http';
import { KEY, findPairs, orderKeys, type Candidate } from './duplicates';
import { audienceFor, firstName, isTestAddress } from '../payments/notifications';
import { isPassportCountry, isValidCpf, isValidPassport, normalizePassport, readDocument } from '../core/document';
import {
  AUDIENCES,
  AccountConflictError,
  RegistrationExistsError,
  type Account,
  type AccountPatch,
  type AdminRegistration,
  type AdminSubmission,
  type Audience,
  type ConsolidationRefusal,
  type Person,
  type AdminStore,
  type ManualStatus,
  type MemberRole,
  type PanelRole,
} from './store';
import { audit, context, slugOf, type Context } from './context';
import type { RefundDeps } from '../refunds/flow';
import { REFUND_ROUTES } from '../refunds/handlers';
import type { Refund } from '../refunds/store';

/** What became of a reminder asked for by hand. */
export type RemindOutcome = 'sent' | 'queued' | 'duplicate' | 'skipped' | 'failed';

export interface AdminDeps extends OutboxDeps {
  /**
   * Owes one payment reminder to a registration under `key` (#225). With `deliver`, tries to
   * send it right away; otherwise the background job sends it. Absent where payments are not set up.
   */
  remind?: (registrationId: string, key: string, now: Date, deliver: boolean) => Promise<RemindOutcome>;
  store: AdminStore;
  /** Refunds (ADR-013); absent where they are not switched on. */
  refunds?: RefundDeps;
  auth: AuthGateway;
  siteUrl: string;
  log: Log;
  now: () => Date;
  /** Milliseconds on a real clock, to bound how long a request keeps sending. Tests replace it. */
  clock?: () => number;
}

/** How long the request that sends an announcement keeps delivering its e-mails before leaving the rest to the background job. */
export const ANNOUNCEMENT_SEND_MS = 40_000;

const CATEGORIES = ['ESTUDANTE_GRADUACAO', 'ESTUDANTE_POS', 'PROFISSIONAL'];
const MANUAL: ManualStatus[] = ['CONFIRMED', 'EXEMPT', 'CANCELLED'];
const ROLES: MemberRole[] = ['ADMIN', 'ORGANIZER', 'REVIEWER'];
export const REASON_MIN = 5;

export type RegistrationState = 'PAID' | 'PENDING' | 'UNPAID' | 'REFUNDED' | 'CONFIRMED' | 'EXEMPT' | 'CANCELLED';

/**
 * What the payments say, before anything an administrator decided. A registration whose
 * payment was refunded is "refunded", not "unpaid": the fee is not owed again (ADR-013).
 */
export function paymentState(registration: Pick<AdminRegistration, 'payments'>): 'PAID' | 'PENDING' | 'REFUNDED' | 'UNPAID' {
  const statuses = registration.payments.map((p) => p.status);
  if (statuses.includes('APPROVED')) return 'PAID';
  if (statuses.includes('PENDING')) return 'PENDING';
  if (statuses.includes('REFUNDED')) return 'REFUNDED';
  return 'UNPAID';
}

// ───────────────────────────── Registrations ─────────────────────────────

/** The refund of a registration that stands, as the registrations list needs it (ADR-013). */
type RefundMark = Pick<Refund, 'id' | 'status' | 'route'>;

/** A registration as the panel shows it. Documents only go to administrators. */
function viewRegistration(r: AdminRegistration, role: PanelRole, refunds?: Map<string, RefundMark>) {
  const payment = paymentState(r);
  const paid = r.payments.find((p) => p.status === 'APPROVED');
  const refund = refunds?.get(r.id) ?? null;
  return {
    id: r.id,
    fullName: r.fullName,
    email: r.email,
    ...(role === 'ADMIN' ? { cpf: r.cpf, passport: r.passport, country: r.country } : {}),
    institution: r.institution,
    category: r.category,
    createdAt: r.createdAt,
    hasAccount: Boolean(r.userId),
    byOrganiser: Boolean(r.createdBy),
    // What counts: the administrator's decision when there is one, the payment otherwise.
    state: (r.manualStatus ?? payment) as RegistrationState,
    // The payment is shown whatever was decided by hand.
    payment,
    paidCents: paid?.amountCents ?? null,
    paidAt: paid?.paidAt ?? null,
    // Refunds (ADR-013), only where they are switched on: how it was paid, the refund that
    // stands, and whether this person may start one (a paid payment with no refund yet).
    ...(refunds
      ? {
          paidWith: paid?.paidWith ?? null,
          refund,
          canRefund: role === 'ADMIN' && !r.deletedAt && Boolean(paid) && !refund,
        }
      : {}),
    manual: r.manualStatus
      ? { status: r.manualStatus, reason: r.manualReason, by: r.manualBy, at: r.manualAt }
      : null,
    deleted: r.deletedAt ? { at: r.deletedAt, by: r.deletedBy, reason: r.deletedReason } : null,
  };
}

async function registrations(request: Request, deps: AdminDeps): Promise<Response> {
  const ctx = await context(request, deps, slugOf(request));
  if ('response' in ctx) return ctx.response;
  const all = await deps.store.listRegistrations(ctx.event.id);
  // How many standing papers each address is an author of: the registration and the papers side by side (#225).
  const papers = new Map<string, number>();
  for (const paper of await deps.store.listSubmissions(ctx.event.id)) {
    if (paper.deletedAt) continue;
    for (const author of paper.authors) papers.set(author.email, (papers.get(author.email) ?? 0) + 1);
  }
  const live = all.filter((r) => !r.deletedAt);
  const count = (state: RegistrationState) => live.filter((r) => (r.manualStatus ?? paymentState(r)) === state).length;
  // The refund that stands for each registration: the list is newest first, so the first one found.
  let refunds: Map<string, RefundMark> | undefined;
  if (deps.refunds) {
    refunds = new Map();
    for (const refund of await deps.refunds.refunds.listRefunds(ctx.event.id)) {
      if (refund.status !== 'CANCELLED' && !refunds.has(refund.preRegistrationId)) {
        refunds.set(refund.preRegistrationId, { id: refund.id, status: refund.status, route: refund.route });
      }
    }
  }
  return json(200, {
    role: ctx.role,
    counts: {
      total: live.length,
      confirmed: count('PAID') + count('CONFIRMED') + count('EXEMPT'),
      pending: count('PENDING'),
      unpaid: count('UNPAID'),
      refunded: count('REFUNDED'),
      cancelled: count('CANCELLED'),
      deleted: all.length - live.length,
    },
    registrations: all.map((r) => ({ ...viewRegistration(r, ctx.role, refunds), papers: papers.get(r.email) ?? 0 })),
  });
}

async function registrationCreate(request: Request, deps: AdminDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const ctx = await context(request, deps, body.eventSlug, 'ADMIN');
  if ('response' in ctx) return ctx.response;
  const fullName = text(body.fullName, 150);
  const email = text(body.email, 200).toLowerCase();
  if (fullName.length < 5) return json(400, { error: 'invalid_name' });
  if (!isEmail(email)) return json(400, { error: 'invalid_email' });
  // Who the person is, by the rules of every other document (ADR-010): a CPF, a passport
  // with the country that issued it, or both.
  const read = readDocument(body);
  if ('problem' in read) return json(400, { error: read.problem });
  const { cpf, passport, country } = read.document;
  const category = text(body.category, 40);
  if (!CATEGORIES.includes(category)) return json(400, { error: 'invalid_category' });
  const manualStatus = body.manualStatus ? MANUAL.find((s) => s === body.manualStatus) : null;
  if (body.manualStatus && !manualStatus) return json(400, { error: 'invalid_status' });
  const reason = text(body.reason, 300);
  if (manualStatus && reason.length < REASON_MIN) return json(400, { error: 'reason_required' });

  try {
    const created = await deps.store.insertRegistration({
      eventId: ctx.event.id,
      fullName,
      email,
      cpf,
      passport,
      // The column holds BR for whoever has no passport.
      country: passport ? country! : 'BR',
      institution: text(body.institution, 200) || null,
      category,
      modality: 'ONLINE',
      locale: emailLocale(text(body.locale, 10)),
      createdBy: ctx.user.id,
      manualStatus: manualStatus ?? null,
      manualReason: manualStatus ? reason : null,
      now: deps.now(),
    });
    await audit(deps, ctx, 'registration.create', 'pre_registration', created.id, { manualStatus: manualStatus ?? null });
    return json(201, { registration: viewRegistration(created, ctx.role) });
  } catch (error) {
    if (error instanceof RegistrationExistsError) return json(409, { error: 'registration_exists' });
    throw error;
  }
}

/** The registration named in the body, if it belongs to the edition the person administers. */
async function target(body: Record<string, unknown>, deps: AdminDeps, ctx: Context) {
  const registration = await deps.store.findRegistration(text(body.id, 40));
  return registration && registration.eventId === ctx.event.id ? registration : null;
}

async function registrationStatus(request: Request, deps: AdminDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const ctx = await context(request, deps, body.eventSlug, 'ADMIN');
  if ('response' in ctx) return ctx.response;
  const registration = await target(body, deps, ctx);
  if (!registration || registration.deletedAt) return json(404, { error: 'registration_not_found' });
  // null puts the registration back in the hands of the payment.
  const status = body.status === null ? null : MANUAL.find((s) => s === body.status);
  if (status === undefined) return json(400, { error: 'invalid_status' });
  const reason = text(body.reason, 300);
  if (reason.length < REASON_MIN) return json(400, { error: 'reason_required' });
  const now = deps.now();
  // What it was before the change, for the audit line.
  const before = { from: registration.manualStatus, payment: paymentState(registration) };
  await deps.store.patchRegistration(registration.id, {
    manualStatus: status,
    manualReason: status ? reason : null,
    manualBy: status ? ctx.user.id : null,
    manualAt: status ? now.toISOString() : null,
  });
  await audit(deps, ctx, 'registration.status', 'pre_registration', registration.id, {
    from: before.from,
    to: status,
    reason,
    payment: before.payment,
  });
  return json(200, { ok: true });
}

async function registrationDelete(request: Request, deps: AdminDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const ctx = await context(request, deps, body.eventSlug, 'ADMIN');
  if ('response' in ctx) return ctx.response;
  const registration = await target(body, deps, ctx);
  if (!registration || registration.deletedAt) return json(404, { error: 'registration_not_found' });
  const reason = text(body.reason, 300);
  if (reason.length < REASON_MIN) return json(400, { error: 'reason_required' });
  // Money was received for it: deleting needs the administrator to say so on purpose (ADR-006).
  if (paymentState(registration) === 'PAID' && body.confirmPaid !== true) {
    return json(409, { error: 'registration_paid' });
  }
  const now = deps.now();
  await deps.store.patchRegistration(registration.id, {
    deletedAt: now.toISOString(),
    deletedBy: ctx.user.id,
    deletedReason: reason,
  });
  await audit(deps, ctx, 'registration.delete', 'pre_registration', registration.id, { reason, payment: paymentState(registration) });
  return json(200, { ok: true });
}

async function registrationRestore(request: Request, deps: AdminDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const ctx = await context(request, deps, body.eventSlug, 'ADMIN');
  if ('response' in ctx) return ctx.response;
  const registration = await target(body, deps, ctx);
  if (!registration || !registration.deletedAt) return json(404, { error: 'registration_not_found' });
  try {
    await deps.store.patchRegistration(registration.id, { deletedAt: null, deletedBy: null, deletedReason: null });
  } catch (error) {
    // Someone registered again with that e-mail, or the account got another registration, in the meantime.
    if (error instanceof RegistrationExistsError) return json(409, { error: 'registration_exists' });
    throw error;
  }
  await audit(deps, ctx, 'registration.restore', 'pre_registration', registration.id);
  return json(200, { ok: true });
}

// ───────────────────────────── Payment reminders by hand (#225) ─────────────────────────────

/** The Brazilian calendar day: one reminder by hand per registration per day, whoever clicks. */
const brDay = (now: Date): string => new Date(now.getTime() - 3 * 3600_000).toISOString().slice(0, 10);

/** Only someone who still owes the fee is reminded: not paid, not refunded, and nothing decided by hand. */
const remindable = (r: AdminRegistration): boolean =>
  !r.deletedAt && !r.manualStatus && (paymentState(r) === 'UNPAID' || paymentState(r) === 'PENDING');

async function remind(request: Request, deps: AdminDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const ctx = await context(request, deps, body.eventSlug);
  if ('response' in ctx) return ctx.response;
  if (!deps.remind) return json(503, { error: 'reminders_unavailable' });
  const now = deps.now();
  const key = (id: string) => `manual:${id}:${brDay(now)}`;

  // One registration: sent on the spot, so the organiser sees what happened.
  if (body.id !== undefined) {
    const registration = await target(body, deps, ctx);
    if (!registration || registration.deletedAt) return json(404, { error: 'registration_not_found' });
    if (!remindable(registration)) return json(409, { error: 'not_remindable' });
    const outcome = await deps.remind(registration.id, key(registration.id), now, true);
    await audit(deps, ctx, 'registration.remind', 'pre_registration', registration.id, { outcome });
    if (outcome === 'duplicate') return json(409, { error: 'already_reminded' });
    return json(200, { ok: true, outcome });
  }

  // Everyone who still owes the fee: queued, and sent by the background job.
  const all = (await deps.store.listRegistrations(ctx.event.id)).filter(remindable);
  const wanted = Array.isArray(body.ids) ? new Set(body.ids.map(String)) : null;
  const chosen = wanted ? all.filter((r) => wanted.has(r.id)) : all;
  let queued = 0;
  let already = 0;
  for (const registration of chosen) {
    const outcome = await deps.remind(registration.id, key(registration.id), now, false);
    if (outcome === 'duplicate') already += 1;
    else queued += 1;
  }
  await audit(deps, ctx, 'registration.remind_all', 'pre_registration', null, { queued, already });
  return json(200, { ok: true, queued, already });
}

// ───────────────────────────── Papers ─────────────────────────────

async function submissions(request: Request, deps: AdminDeps): Promise<Response> {
  const ctx = await context(request, deps, slugOf(request));
  if ('response' in ctx) return ctx.response;
  const all = await deps.store.listSubmissions(ctx.event.id);
  // For each paper: is at least one of its authors registered and confirmed? (the edital's condition)
  const registrations = (await deps.store.listRegistrations(ctx.event.id))
    .filter((r) => !r.deletedAt)
    .map((r) => ({ ...r, state: (r.manualStatus ?? paymentState(r)) as RegistrationState }));
  // An author is the person of a registration by the address or by the document (ADR-010,
  // decision 11): someone registered under another e-mail is still registered. A passport
  // registered before the form asked for its country (stored as BR) matches by the number.
  // And by any address of the person's list (ADR-011): a paper may list one, the registration another.
  const accounts = await deps.store.listAccounts();
  const holderOf = new Map<string, Account>();
  for (const account of accounts) for (const address of [account.email.toLowerCase(), ...account.otherEmails]) holderOf.set(address, account);
  type Line = AdminSubmission['authors'][number];
  const registrationOf = (a: Line): RegistrationState | null => {
    const person = holderOf.get(a.email);
    const found =
      registrations.find((r) => r.email === a.email) ??
      (person ? registrations.find((r) => r.userId === person.id || holderOf.get(r.email) === person) : undefined) ??
      (a.cpf ? registrations.find((r) => r.cpf === a.cpf) : undefined) ??
      (a.passport ? registrations.find((r) => r.passport === a.passport && (r.country === a.country || r.country === 'BR')) : undefined);
    return found?.state ?? null;
  };
  const isConfirmed = (a: Line) => ['PAID', 'CONFIRMED', 'EXEMPT'].includes(registrationOf(a) ?? '');
  // Only an Administrador sees a document (ADR-008, decision 9; ADR-010, decision 10).
  const admin = ctx.role === 'ADMIN';
  // The same document under more than one address, among the papers that stand: one person
  // listed in two ways. The limits already count them as one; this is for someone to look.
  // Addresses of one person's list are one address here, the one they log in with (ADR-011).
  const sameDocument = new Map<string, { cpf: string | null; passport: string | null; country: string | null; lines: Map<string, { email: string; fullName: string; papers: number[] }> }>();
  for (const paper of all.filter((s) => !s.deletedAt)) {
    for (const a of paper.authors) {
      const keys = [a.cpf ? `cpf:${a.cpf}` : null, a.passport ? `passport:${a.country}:${a.passport}` : null].filter((k): k is string => k !== null);
      for (const key of keys) {
        const byCpf = key.startsWith('cpf:');
        const group = sameDocument.get(key) ?? {
          cpf: byCpf ? (a.cpf ?? null) : null,
          passport: byCpf ? null : (a.passport ?? null),
          country: byCpf ? null : (a.country ?? null),
          lines: new Map(),
        };
        const address = holderOf.get(a.email)?.email ?? a.email;
        const line = group.lines.get(address) ?? { email: address, fullName: a.fullName, papers: [] };
        if (!line.papers.includes(paper.number)) line.papers.push(paper.number);
        group.lines.set(address, line);
        sameDocument.set(key, group);
      }
    }
  }
  // The account that holds a listed document under yet another address is the same person too
  // (#357): shown with no paper, since the place waits until the line says the account's e-mail.
  // That account is where an address of the group can be kept: `userId` says which, and
  // `canKeep` marks the addresses that have no account of their own.
  const keeper = new Map<string, Account>();
  if (admin && sameDocument.size > 0) {
    for (const account of accounts) {
      const keys = [account.cpf ? `cpf:${account.cpf}` : null, account.passport ? `passport:${account.country}:${account.passport}` : null];
      for (const key of keys) {
        const group = key ? sameDocument.get(key) : undefined;
        if (!group || !key) continue;
        keeper.set(key, account);
        if (!group.lines.has(account.email)) group.lines.set(account.email, { email: account.email, fullName: account.fullName, papers: [] });
      }
    }
  }
  return json(200, {
    role: ctx.role,
    // Closed by hand (#236): since when and by whom; null while open.
    closed: await deps.store.submissionsClosed(ctx.event.id),
    counts: { total: all.filter((s) => !s.deletedAt).length, withdrawn: all.filter((s) => s.deletedAt).length },
    // To administrators only: it is made of documents.
    ...(admin
      ? {
          sameDocument: [...sameDocument]
            .filter(([, g]) => g.lines.size > 1)
            .map(([key, g]) => ({
              cpf: g.cpf,
              passport: g.passport,
              country: g.country,
              userId: keeper.get(key)?.id ?? null,
              // `account` marks the address the holder of the document logs in with (#408).
              lines: [...g.lines.values()].map((l) => ({ ...l, canKeep: keeper.has(key) && !holderOf.has(l.email), account: keeper.get(key)?.email === l.email })),
            })),
        }
      : {}),
    submissions: all.map((s) => ({
      ...s,
      // Each author with the state of their registration, or null when they have none (#225).
      authors: s.authors.map(({ cpf, passport, country, ...a }) => ({
        ...a,
        ...(admin ? { cpf, passport, country } : {}),
        registration: registrationOf({ ...a, cpf, passport, country }),
      })),
      authorRegistered: s.authors.some(isConfirmed),
    })),
  });
}

/**
 * The organisers' switch (#236): closed, nobody sends, changes or withdraws a paper,
 * whatever the published date says; reopened, everything works again.
 */
async function submissionsSwitch(request: Request, deps: AdminDeps, close: boolean): Promise<Response> {
  const body = await readJsonObject(request);
  const ctx = await context(request, deps, body.eventSlug);
  if ('response' in ctx) return ctx.response;
  const changed = await deps.store.setSubmissionsClosed(ctx.event.id, close ? { at: deps.now(), by: ctx.user.id } : null);
  // Two organisers pressing the same button: the second one changes nothing and is told how things stand.
  if (changed) await audit(deps, ctx, close ? 'submissions.close' : 'submissions.reopen', 'event', ctx.event.id);
  return json(200, { ok: true, changed, closed: await deps.store.submissionsClosed(ctx.event.id) });
}

// ───────────────────────────── Reviewers of a paper (#232) ─────────────────────────────

/**
 * A paper with someone to review it is under review, and its authors can no longer
 * change it; with nobody left it goes back to "enviado". Other states are left alone.
 */
async function settleStatus(deps: AdminDeps, submissionId: string, now: Date): Promise<void> {
  const paper = await deps.store.findSubmission(submissionId);
  if (!paper || paper.deletedAt) return;
  if (paper.reviewers.length > 0 && paper.status === 'SUBMITTED') {
    await deps.store.setSubmissionStatus(paper.id, 'UNDER_REVIEW', now);
  } else if (paper.reviewers.length === 0 && paper.status === 'UNDER_REVIEW') {
    await deps.store.setSubmissionStatus(paper.id, 'SUBMITTED', now);
  }
}

/**
 * The organisers choose who reviews each paper: at least one person, as many as
 * they want. The review is not blind, so the only people kept out are the paper's
 * own authors.
 */
async function reviewerChange(request: Request, deps: AdminDeps, assign: boolean): Promise<Response> {
  const body = await readJsonObject(request);
  const ctx = await context(request, deps, body.eventSlug);
  if ('response' in ctx) return ctx.response;
  const paper = await deps.store.findSubmission(text(body.submissionId, 40));
  if (!paper || paper.eventId !== ctx.event.id || paper.deletedAt) return json(404, { error: 'submission_not_found' });
  const userId = text(body.userId, 40);
  const now = deps.now();

  if (!assign) {
    const removed = await deps.store.unassignReviewer(paper.id, userId);
    if (!removed) return json(404, { error: 'reviewer_not_found' });
    await settleStatus(deps, paper.id, now);
    await audit(deps, ctx, 'reviewer.unassign', 'submission', paper.id, { userId, number: paper.number });
    await notifyUsers([{ userId, eventId: ctx.event.id, kind: 'review.unassigned', data: { number: paper.number, title: paper.title } }], deps);
    return json(200, { ok: true });
  }

  // Only someone who holds the Avaliador role in this edition.
  const reviewer = (await deps.store.listMembers(ctx.event.id)).find((m) => m.userId === userId && m.role === 'REVIEWER');
  if (!reviewer) return json(400, { error: 'not_a_reviewer' });
  // An author by the address, or by the document under any address (ADR-010).
  const account = await deps.store.findAccount(reviewer.userId);
  const isAuthor = paper.authors.some(
    (a) =>
      a.email === reviewer.email.toLowerCase() ||
      (Boolean(account?.cpf) && a.cpf === account!.cpf) ||
      (Boolean(account?.passport) && a.passport === account!.passport && a.country === account!.country),
  );
  if (isAuthor) return json(409, { error: 'reviewer_is_author' });
  const added = await deps.store.assignReviewer(paper.id, reviewer.userId, ctx.user.id, now);
  // Asked twice (two organisers, a double click): the person reviews it once and is told once.
  if (!added) return json(200, { ok: true, already: true });
  await settleStatus(deps, paper.id, now);
  await audit(deps, ctx, 'reviewer.assign', 'submission', paper.id, { userId, number: paper.number });

  const url = `${deps.siteUrl.replace(/\/+$/, '')}/${encodeURIComponent(ctx.event.slug)}/avaliacoes`;
  await sendThroughOutbox(
    [
      {
        to: reviewer.email,
        dedupeKey: `review:${paper.id}:${reviewer.userId}:${now.getTime()}`,
        subject: `Trabalho nº ${paper.number} para avaliar`,
        ...layoutEmail({
          greeting: `Olá, ${firstName(reviewer.fullName)}.`,
          paragraphs: [
            `A comissão organizadora do ${ctx.event.name} indicou você para avaliar o trabalho nº ${paper.number}, "${paper.title}".`,
            'O arquivo e os dados do trabalho estão em "Trabalhos para avaliar", no site.',
          ],
          linkLabel: 'Abrir os trabalhos para avaliar',
          link: url,
          signature: `Comissão organizadora do ${ctx.event.name}`,
        }),
      },
    ],
    deps,
    now,
  );
  await notifyUsers(
    [{ userId: reviewer.userId, eventId: ctx.event.id, kind: 'review.assigned', data: { number: paper.number, title: paper.title } }],
    deps,
  );
  return json(200, { ok: true });
}

// ───────────────────────────── People and roles ─────────────────────────────

/** The administrator (or owner) asking, and the account they ask about, when they may act on it. */
async function onAccount(
  request: Request,
  deps: AdminDeps,
  body: Record<string, unknown>,
): Promise<{ ctx: Context; target: Account; owner: boolean } | { response: Response }> {
  const ctx = await context(request, deps, body.eventSlug, 'ADMIN');
  if ('response' in ctx) return ctx;
  const id = text(body.userId, 40);
  const target = id ? await deps.store.findAccount(id) : null;
  if (!target) return { response: json(404, { error: 'account_not_found' }) };
  const admin = (await deps.store.listMembers(ctx.event.id)).some((m) => m.userId === target.id && m.role === 'ADMIN');
  const viewer = { id: ctx.user.id, role: ctx.role, owner: await isOwner(deps, ctx.user.id) };
  if (!mayActOn(viewer, { id: target.id, owner: target.owner, admin })) return { response: json(403, { error: 'owner_only' }) };
  return { ctx, target, owner: viewer.owner };
}

const loginUrl = (deps: AdminDeps, ctx: Context) => `${deps.siteUrl.replace(/\/+$/, '')}/${encodeURIComponent(ctx.event.slug)}/conta/entrar`;

/** A short notice to an account's address about something done to it by the organisers. */
const accountNotice = (to: string, name: string, eventName: string, key: string, subject: string, paragraphs: string[], link: string): OutboxMail => ({
  to,
  dedupeKey: key,
  subject: `${subject} (${eventName})`,
  ...layoutEmail({
    greeting: name ? `Olá, ${firstName(name)}.` : 'Olá.',
    paragraphs: [...paragraphs, 'Se você não esperava esta mensagem, responda a este e-mail para falar com a organização.'],
    linkLabel: 'Entrar no site',
    link,
    signature: `Comissão organizadora do ${eventName}`,
  }),
});

/**
 * An administrator corrects someone's name or institution (#269). The e-mail the person logs in
 * with and the document (CPF, passport with its country) are only the owner's to change (#272,
 * ADR-010): from anyone else they are ignored. The owner is how a wrong document is corrected,
 * since the person gives each kind once.
 */
async function accountUpdate(request: Request, deps: AdminDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const found = await onAccount(request, deps, body);
  if ('response' in found) return found.response;
  const { ctx, target, owner } = found;
  const patch: AccountPatch = {};
  if (owner && body.email !== undefined) {
    const email = text(body.email, 200).toLowerCase();
    if (!isEmail(email)) return json(400, { error: 'invalid_email' });
    if (email !== target.email) patch.email = email;
  }
  if (owner && body.cpf !== undefined) {
    const cpf = typeof body.cpf === 'string' ? body.cpf.replace(/\D/g, '') : '';
    // Empty takes the document off the account, so the person can give the right one in Minha área.
    if (cpf && !isValidCpf(cpf)) return json(400, { error: 'invalid_cpf' });
    if ((cpf || null) !== target.cpf) patch.cpf = cpf || null;
  }
  if (owner && body.passport !== undefined) {
    const passport = normalizePassport(body.passport);
    const country = text(body.country, 2).toUpperCase();
    if (!passport) {
      // Empty takes the passport off the account, and its country with it.
      if (target.passport) patch.passport = null;
    } else {
      if (!isValidPassport(passport)) return json(400, { error: 'invalid_passport' });
      if (!isPassportCountry(country)) return json(400, { error: 'invalid_country' });
      if (passport !== target.passport || country !== target.country) {
        patch.passport = passport;
        patch.country = country;
      }
    }
  }
  if (body.fullName !== undefined) {
    const fullName = text(body.fullName, 150);
    if (fullName.length < 3) return json(400, { error: 'invalid_name' });
    if (fullName !== target.fullName) patch.fullName = fullName;
  }
  if (body.institution !== undefined) {
    const institution = text(body.institution, 200) || null;
    if (institution !== target.institution) patch.institution = institution;
  }
  const fields = Object.keys(patch);
  if (fields.length === 0) return json(200, { ok: true, changed: false });
  // An address another account already has (#289): asked here, because Supabase Auth answers it with
  // a 500 and a database error, not with a clear "in use".
  // An address of the person's own list is theirs to log in with (ADR-011): it becomes the primary one.
  if (patch.email && ((await deps.store.findUserByEmail(patch.email))?.id ?? target.id) !== target.id) return json(409, { error: 'email_in_use' });
  // Nor an address that is already another author of one of this person's papers: their line
  // could not take it (ADR-010).
  if (patch.email && (await deps.store.shareAPaper(target.email, patch.email))) return json(409, { error: 'email_in_paper' });
  // Then the login service: it still knows best whether the address is taken.
  if (patch.email && (await deps.auth.setEmail(target.id, patch.email)) === 'in_use') return json(409, { error: 'email_in_use' });
  try {
    await deps.store.updateAccount(target.id, patch, deps.now());
  } catch (error) {
    // Nothing half done: the login goes back to the address the account still has.
    if (patch.email) await deps.auth.setEmail(target.id, target.email).catch(() => undefined);
    if (error instanceof AccountConflictError) return json(409, { error: patch.cpf || patch.passport ? 'document_in_use' : 'email_in_use' });
    throw error;
  }
  // The person's lines in papers follow: the new address, and the document the account now
  // has. Otherwise their papers would stop being theirs (ADR-010, decision 9).
  if (patch.email || patch.cpf !== undefined || patch.passport !== undefined) {
    const cpf = patch.cpf !== undefined ? patch.cpf : target.cpf;
    const passport = patch.passport !== undefined ? patch.passport : target.passport;
    const country = patch.passport ? (patch.country ?? null) : patch.passport === null ? null : target.country;
    const document = cpf || passport ? { cpf, passport, country } : null;
    await deps.store.syncAuthorLines(target.email, patch.email ?? target.email, document);
    // The lines under the person's other addresses take the document too (ADR-011).
    for (const other of target.otherEmails) if (other !== patch.email) await deps.store.syncAuthorLines(other, other, document);
  }
  await audit(deps, ctx, 'account.update', 'user', target.id, { email: target.email, fields, ...(patch.email ? { newEmail: patch.email } : {}) });
  // A changed address is told to the old one, which is where a surprised owner of the account would look.
  if (patch.email && target.id !== ctx.user.id) {
    await sendThroughOutbox(
      [
        accountNotice(target.email, target.fullName, ctx.event.name, `account-email:${target.id}:${deps.now().getTime()}`, 'O e-mail da sua conta foi alterado', [
          `A organização do ${ctx.event.name} alterou o e-mail da sua conta no site para ${patch.email}. A partir de agora, entre no site com esse endereço.`,
        ], loginUrl(deps, ctx)),
      ],
      deps,
      deps.now(),
    );
  }
  // The person is told that someone else changed their data, unless they did it themselves.
  if (target.id !== ctx.user.id) {
    await notifyUsers([{ userId: target.id, eventId: ctx.event.id, kind: 'account.updated', data: {} }], deps);
  }
  return json(200, { ok: true, changed: true });
}

/**
 * The owner, and only the owner, sets someone's password (#272). The person is told by e-mail
 * that it was changed, never what it is: the owner passes it on.
 */
async function accountPasswordSet(request: Request, deps: AdminDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const found = await onAccount(request, deps, body);
  if ('response' in found) return found.response;
  const { ctx, target, owner } = found;
  if (!owner) return json(403, { error: 'owner_only' });
  const password = typeof body.password === 'string' ? body.password : '';
  if (isWeakPassword(password, target.email)) return json(400, { error: 'weak_password' });
  await deps.auth.setPassword(target.id, password);
  await audit(deps, ctx, 'account.password_set', 'user', target.id, { email: target.email });
  if (target.id !== ctx.user.id) {
    await sendThroughOutbox(
      [
        accountNotice(target.email, target.fullName, ctx.event.name, `account-password:${target.id}:${deps.now().getTime()}`, 'A senha da sua conta foi alterada', [
          `A organização do ${ctx.event.name} definiu uma nova senha para a sua conta no site e vai informá-la a você.`,
          'Depois de entrar, você pode escolher outra senha pelo link "Esqueci minha senha".',
        ], loginUrl(deps, ctx)),
      ],
      deps,
      deps.now(),
    );
  }
  return json(200, { ok: true });
}

/**
 * An administrator sends someone the e-mail to choose a new password (#270). The link goes
 * to the person's own address and nowhere else: not to the screen, not to the administrator.
 */
async function accountPasswordLink(request: Request, deps: AdminDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const found = await onAccount(request, deps, body);
  if ('response' in found) return found.response;
  const { ctx, target } = found;
  const start = await deps.auth.startRecovery(target.email);
  if (!start) return json(409, { error: 'account_without_login' });
  const url = `${deps.siteUrl.replace(/\/+$/, '')}/${encodeURIComponent(ctx.event.slug)}/conta/nova-senha?token_hash=${encodeURIComponent(start.tokenHash)}&type=recovery`;
  const recorded = await sendThroughOutbox(
    [
      {
        to: target.email,
        dedupeKey: `password-link:${target.id}:${deps.now().getTime()}`,
        subject: `Escolha uma nova senha (${ctx.event.name})`,
        ...layoutEmail({
          greeting: target.fullName ? `Olá, ${firstName(target.fullName)}.` : 'Olá.',
          paragraphs: [
            `A organização do ${ctx.event.name} pediu o envio deste link para você escolher uma nova senha da sua conta no site.`,
            'Se você não esperava esta mensagem, ignore: sua senha atual continua valendo.',
          ],
          linkLabel: 'Escolher nova senha',
          link: url,
          signature: `Comissão organizadora do ${ctx.event.name}`,
        }),
      },
    ],
    deps,
    deps.now(),
  );
  await audit(deps, ctx, 'account.password_link', 'user', target.id, { email: target.email });
  return json(200, { ok: true, queued: recorded > 0 });
}

/**
 * An administrator sends the confirmation link again to someone who never confirmed the
 * e-mail (#398). Like the new-password link, it goes to the person's own address and nowhere else.
 */
async function accountConfirmLink(request: Request, deps: AdminDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const found = await onAccount(request, deps, body);
  if ('response' in found) return found.response;
  const { ctx, target } = found;
  // Only for a login that exists and is unconfirmed: asking a link for an address without
  // a login would create one, apart from the account that is listed.
  if (!(await deps.auth.listUnconfirmed()).includes(target.id)) return json(409, { error: 'already_confirmed' });
  const start = await deps.auth.startSignup(target.email, target.fullName);
  if (start.kind !== 'link') return json(409, { error: 'already_confirmed' });
  const url = `${deps.siteUrl.replace(/\/+$/, '')}/${encodeURIComponent(ctx.event.slug)}/conta/confirmar?token_hash=${encodeURIComponent(start.tokenHash)}&type=signup`;
  const recorded = await sendThroughOutbox(
    [
      {
        to: target.email,
        dedupeKey: `confirm-link:${target.id}:${deps.now().getTime()}`,
        ...renderAccountEmail('confirm', 'pt-BR', { firstName: target.fullName ? firstName(target.fullName) : '', eventName: ctx.event.name, url }),
      },
    ],
    deps,
    deps.now(),
  );
  await audit(deps, ctx, 'account.confirm_link', 'user', target.id, { email: target.email });
  return json(200, { ok: true, queued: recorded > 0 });
}

/**
 * What each standing gives and takes (#268): an organiser only reviewers, an administrator
 * reviewers and organisers, the owner (the platform administrator) any role.
 */
const grantable = (role: PanelRole, owner: boolean): MemberRole[] =>
  owner ? ROLES : role === 'ADMIN' ? ['ORGANIZER', 'REVIEWER'] : ['REVIEWER'];

/** An account the automatic tests made for one run. On the shared dev site only test accounts see those. */
const RUN_ADDRESS = /^e2e\+[^@]*@sieamb\.org$/i;

const isOwner = async (deps: AdminDeps, userId: string): Promise<boolean> =>
  (await deps.store.findAccount(userId))?.owner === true;

/**
 * Whether the person may change someone's account or send them a new-password link
 * (#269, #270): the owner for anyone; an administrator for themselves and for people
 * who are neither administrators nor the owner.
 */
const mayActOn = (viewer: { id: string; role: PanelRole; owner: boolean }, target: { id: string; owner: boolean; admin: boolean }): boolean =>
  viewer.owner || (viewer.role === 'ADMIN' && (target.id === viewer.id || (!target.owner && !target.admin)));

async function members(request: Request, deps: AdminDeps): Promise<Response> {
  const ctx = await context(request, deps, slugOf(request));
  if ('response' in ctx) return ctx.response;
  const owner = await isOwner(deps, ctx.user.id);
  const admin = ctx.role === 'ADMIN';
  const shown = (email: string) => isTestAddress(ctx.user.email) || !RUN_ADDRESS.test(email);
  const all = await deps.store.listMembers(ctx.event.id);
  const adminIds = new Set(all.filter((m) => m.role === 'ADMIN').map((m) => m.userId));
  const viewer = { id: ctx.user.id, role: ctx.role, owner };
  // Whether an e-mail is confirmed is kept by the login service. Without its answer the list
  // still loads, with nobody marked (#398).
  const unconfirmed = new Set(
    await deps.auth.listUnconfirmed().catch((error: unknown) => {
      deps.log('admin_unconfirmed_list_failed', { error: error instanceof Error ? error.message : 'unknown' });
      return [] as string[];
    }),
  );
  return json(200, {
    role: ctx.role,
    owner,
    canManage: grantable(ctx.role, owner),
    // An organiser is not told who the administrators are, nor who was invited to be one (#264).
    members: all.filter((m) => (admin || m.role !== 'ADMIN') && shown(m.email)),
    invites: (await deps.store.listInvites(ctx.event.id)).filter((i) => (admin || i.role !== 'ADMIN') && shown(i.email)),
    // Every account with its roles in this edition (#268). Nobody is shown a role above their own (#275):
    // an organiser sees no Administrador role and nobody but the owner sees who the owner is.
    accounts: (await deps.store.listAccounts())
      .filter((a) => shown(a.email))
      .map((a) => ({
        userId: a.id,
        email: a.email,
        /** The person's other addresses (ADR-011); only the owner takes one off. */
        otherEmails: a.otherEmails,
        /** Kept on the account and never confirmed: the link can be sent again (#422). */
        unconfirmedEmails: a.unconfirmedEmails,
        fullName: a.fullName,
        institution: a.institution,
        // The document is only for the owner, who is the one who can reset it (#272).
        ...(owner ? { cpf: a.cpf, passport: a.passport, country: a.country } : {}),
        owner: owner && a.owner,
        roles: ROLES.filter((r) => (admin || r !== 'ADMIN') && all.some((m) => m.userId === a.id && m.role === r)),
        canEdit: mayActOn(viewer, { id: a.id, owner: a.owner, admin: adminIds.has(a.id) }),
        /** The person never used the link that confirms the e-mail: they cannot log in yet (#398). */
        unconfirmed: unconfirmed.has(a.id),
      })),
  });
}

/**
 * Keeps one more address in a person's list (ADR-011, #377), from the notice "the same person
 * under more than one e-mail". Only an address that this edition already shows to be the
 * person's: a paper or a registration lists it with the document of the account. That, and
 * the administrator's decision, is what makes it count without a confirmation link. The owner
 * keeps any address (#447): it counts at once and the person is told.
 */
async function accountEmailAdd(request: Request, deps: AdminDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const found = await onAccount(request, deps, body);
  if ('response' in found) return found.response;
  const { ctx, target, owner } = found;
  const email = text(body.email, 200).toLowerCase();
  if (!isEmail(email)) return json(400, { error: 'invalid_email' });
  if (email === target.email.toLowerCase() || target.otherEmails.includes(email)) return json(200, { ok: true, changed: false });
  // An address with an account of its own is two accounts of one person: that is joined, not kept here.
  if (await deps.store.findUserByEmail(email)) return json(409, { error: 'email_in_use' });
  const sameAs = (cpf: string | null, passport: string | null, country: string | null) =>
    (cpf !== null && cpf === target.cpf) || (passport !== null && target.passport !== null && passport === target.passport && country === target.country);
  const listed =
    (await deps.store.listSubmissions(ctx.event.id)).some((s) => !s.deletedAt && s.authors.some((a) => a.email === email && sameAs(a.cpf ?? null, a.passport ?? null, a.country ?? null))) ||
    (await deps.store.listRegistrations(ctx.event.id)).some((r) => !r.deletedAt && r.email === email && sameAs(r.cpf, r.passport, r.country));
  // The owner's word is enough (#447), as it is for changing the address someone logs in with.
  if (!listed && !owner) return json(409, { error: 'email_not_same_person' });
  // A paper that lists both addresses would have the person twice.
  for (const own of [target.email, ...target.otherEmails]) {
    if (await deps.store.shareAPaper(own, email)) return json(409, { error: 'email_in_paper' });
  }
  try {
    await deps.store.addEmail(target.id, email, ctx.user.id, deps.now());
  } catch (error) {
    if (error instanceof AccountConflictError) return json(409, { error: 'email_in_use' });
    throw error;
  }
  await audit(deps, ctx, 'account.email_add', 'user', target.id, { email: target.email, added: email, ...(listed ? {} : { byOwner: true }) });
  if (target.id !== ctx.user.id) {
    await sendThroughOutbox(
      [
        accountNotice(target.email, target.fullName, ctx.event.name, `account-email-add:${target.id}:${email}`, 'Outro e-mail foi guardado na sua conta', [
          listed
            ? `A organização do ${ctx.event.name} guardou o endereço ${email} na sua conta, porque ele aparece com o seu documento em um trabalho ou em uma inscrição. O que estiver nesse endereço passa a aparecer na sua conta.`
            : `A organização do ${ctx.event.name} guardou o endereço ${email} na sua conta. O que estiver nesse endereço passa a aparecer na sua conta.`,
          `Você continua entrando no site com ${target.email}.`,
        ], loginUrl(deps, ctx)),
      ],
      deps,
      deps.now(),
    );
    await notifyUsers([{ userId: target.id, eventId: ctx.event.id, kind: 'account.updated', data: {} }], deps);
  }
  return json(200, { ok: true, changed: true });
}

/**
 * The link that confirms a second address, as an e-mail to that address and nowhere else
 * (#422). A new link replaces the one before. Null when the account has no such address.
 */
async function emailConfirmMail(deps: AdminDeps, ctx: Context, account: Pick<Account, 'id' | 'email' | 'fullName'>, address: string): Promise<OutboxMail | null> {
  const { token, hash } = newEmailConfirmToken();
  const now = deps.now();
  if (!(await deps.store.setEmailConfirmToken(account.id, address, hash, now))) return null;
  return {
    to: address,
    dedupeKey: `email-confirm-link:${account.id}:${hash.slice(0, 16)}`,
    ...renderAccountEmail('confirmEmail', 'pt-BR', {
      firstName: account.fullName ? firstName(account.fullName) : '',
      eventName: ctx.event.name,
      accountEmail: maskEmail(account.email),
      url: emailConfirmUrl(deps.siteUrl, ctx.event.slug, token),
    }),
  };
}

/** An administrator sends the confirmation link to an address the account kept and never confirmed (#422). */
async function accountEmailConfirmLink(request: Request, deps: AdminDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const found = await onAccount(request, deps, body);
  if ('response' in found) return found.response;
  const { ctx, target } = found;
  const email = text(body.email, 200).toLowerCase();
  if (!target.unconfirmedEmails.includes(email)) return json(409, { error: 'already_confirmed' });
  const mail = await emailConfirmMail(deps, ctx, target, email);
  if (!mail) return json(409, { error: 'already_confirmed' });
  const recorded = await sendThroughOutbox([mail], deps, deps.now());
  await audit(deps, ctx, 'account.email_confirm_link', 'user', target.id, { email: target.email, address: email });
  return json(200, { ok: true, queued: recorded > 0 });
}

/** Takes an address off a person's list: the owner only, as with changing someone's e-mail (ADR-008 9a, ADR-011). */
async function accountEmailRemove(request: Request, deps: AdminDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const found = await onAccount(request, deps, body);
  if ('response' in found) return found.response;
  const { ctx, target, owner } = found;
  if (!owner) return json(403, { error: 'owner_only' });
  const email = text(body.email, 200).toLowerCase();
  if (!(await deps.store.removeEmail(target.id, email))) return json(404, { error: 'email_not_found' });
  await audit(deps, ctx, 'account.email_remove', 'user', target.id, { email: target.email, removed: email });
  return json(200, { ok: true });
}

// ───────────────────────────── Possible duplicates (ADR-012, #370) ─────────────────────────────

/** A document as the audit log may hold it (ADR-010, decision 10): enough to recognise, not to read. */
const maskedDocument = (cpf: string | null, passport: string | null, country: string | null): string | null =>
  cpf ? `***.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-**` : passport ? `${'*'.repeat(Math.max(passport.length - 3, 0))}${passport.slice(-3)} (${country ?? ''})` : null;

/**
 * Accounts, and registrations of the edition that no account has, that may be the same person:
 * the same document, the same name, or addresses a few characters apart. For Administrador and
 * the owner only: it shows documents, and nobody else is told that a possible duplicate exists.
 */
async function duplicates(request: Request, deps: AdminDeps): Promise<Response> {
  const ctx = await context(request, deps, slugOf(request), 'ADMIN');
  if ('response' in ctx) return ctx.response;
  const owner = await isOwner(deps, ctx.user.id);
  const viewer = { id: ctx.user.id, role: ctx.role, owner };
  const shown = (email: string) => isTestAddress(ctx.user.email) || !RUN_ADDRESS.test(email);
  const accounts = (await deps.store.listAccounts()).filter((a) => shown(a.email));
  const registrations = (await deps.store.listRegistrations(ctx.event.id)).filter((r) => !r.deletedAt && shown(r.email));
  const members = await deps.store.listMembers(ctx.event.id);
  const papers = (await deps.store.listSubmissions(ctx.event.id)).filter((s) => !s.deletedAt);
  const unconfirmed = new Set(await deps.auth.listUnconfirmed().catch(() => [] as string[]));
  const adminIds = new Set(members.filter((m) => m.role === 'ADMIN').map((m) => m.userId));
  const stateOf = (r: AdminRegistration | undefined): RegistrationState | null => (r ? ((r.manualStatus ?? paymentState(r)) as RegistrationState) : null);
  const papersOf = (emails: string[]) => papers.filter((s) => s.authors.some((a) => emails.includes(a.email))).map((s) => s.number);

  const sides = new Map<string, Record<string, unknown> & { mayAct: boolean }>();
  const candidates: Candidate[] = [];
  for (const a of accounts) {
    const emails = [a.email.toLowerCase(), ...a.otherEmails];
    candidates.push({ key: `user:${a.id}`, kind: 'user', fullName: a.fullName, emails, cpf: a.cpf, passport: a.passport, country: a.country });
    sides.set(`user:${a.id}`, {
      key: `user:${a.id}`,
      kind: 'user',
      fullName: a.fullName,
      email: a.email,
      otherEmails: a.otherEmails,
      cpf: a.cpf,
      passport: a.passport,
      country: a.country,
      registration: stateOf(registrations.find((r) => r.userId === a.id)),
      papers: papersOf(emails),
      roles: ROLES.filter((role) => members.some((m) => m.userId === a.id && m.role === role)),
      unconfirmed: unconfirmed.has(a.id),
      // The owner's account, and the account of whoever is looking, are never the one that goes away.
      canGo: !a.owner && a.id !== ctx.user.id,
      mayAct: mayActOn(viewer, { id: a.id, owner: a.owner, admin: adminIds.has(a.id) }),
    });
  }
  for (const r of registrations.filter((x) => !x.userId)) {
    const email = r.email.toLowerCase();
    candidates.push({ key: `registration:${r.id}`, kind: 'registration', fullName: r.fullName, emails: [email], cpf: r.cpf, passport: r.passport, country: r.country });
    sides.set(`registration:${r.id}`, {
      key: `registration:${r.id}`,
      kind: 'registration',
      fullName: r.fullName,
      email: r.email,
      otherEmails: [],
      cpf: r.cpf,
      passport: r.passport,
      country: r.passport ? r.country : null,
      registration: stateOf(r),
      papers: papersOf([email]),
      roles: [],
      unconfirmed: false,
      canGo: true,
      mayAct: true,
    });
  }
  const dismissed = new Set(await deps.store.listDismissals(ctx.event.id));
  return json(200, {
    pairs: findPairs(candidates, dismissed).map((pair) => {
      const [{ mayAct: a, ...first }, { mayAct: b, ...second }] = [sides.get(pair.first)!, sides.get(pair.second)!];
      // What fits the pair (#413): a registration is joined to an account that has none; when the
      // account has one already, the other is a second registration of the person, removed only
      // if nothing was paid for it. Anything else is decided by hand.
      const loose = [first, second].find((s) => s.kind === 'registration');
      const account = [first, second].find((s) => s.kind === 'user');
      const action = !loose || !account?.registration ? 'join' : loose.registration === 'UNPAID' ? 'keepEmail' : 'manual';
      return { reasons: pair.reasons, first, second, canAct: a && b, action };
    }),
  });
}

/** The account behind a `user:<id>` key that the person may act on, or the response that says why not. */
async function accountOfKey(deps: AdminDeps, ctx: Context, key: string): Promise<{ account: Account } | { response: Response }> {
  const account = key.startsWith('user:') ? await deps.store.findAccount(key.slice('user:'.length)) : null;
  if (!account) return { response: json(404, { error: 'account_not_found' }) };
  const admin = (await deps.store.listMembers(ctx.event.id)).some((m) => m.userId === account.id && m.role === 'ADMIN');
  const viewer = { id: ctx.user.id, role: ctx.role, owner: await isOwner(deps, ctx.user.id) };
  if (!mayActOn(viewer, { id: account.id, owner: account.owner, admin })) return { response: json(403, { error: 'owner_only' }) };
  return { account };
}

/** "Not the same person": the pair stops being listed, with who said so and when. */
async function duplicateDismiss(request: Request, deps: AdminDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const ctx = await context(request, deps, body.eventSlug, 'ADMIN');
  if ('response' in ctx) return ctx.response;
  const [a, b] = [text(body.first, 60), text(body.second, 60)];
  if (!KEY.test(a) || !KEY.test(b) || a === b) return json(400, { error: 'invalid_pair' });
  const [first, second] = orderKeys(a, b);
  await deps.store.dismissDuplicate(ctx.event.id, first, second, ctx.user.id);
  await audit(deps, ctx, 'duplicate.dismiss', 'duplicate', null, { first, second });
  return json(200, { ok: true });
}

const REFUSAL_STATUS: Record<ConsolidationRefusal, number> = {
  same_account: 400,
  account_not_found: 404,
  registration_not_found: 404,
  owner_account: 403,
  both_registered: 409,
  share_a_paper: 409,
  reviews_own_paper: 409,
  registration_taken: 409,
};

/**
 * Joins two entries of one person: `keep` is the account that stays, `gone` the account that
 * goes away or the registration that is joined to it. One database step moves everything, and
 * it cannot be undone (Rodrigo, 2026-12-06): the audit line says what was moved, and both
 * addresses are told.
 */
async function duplicateConsolidate(request: Request, deps: AdminDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const ctx = await context(request, deps, body.eventSlug, 'ADMIN');
  if ('response' in ctx) return ctx.response;
  const [keepKey, goneKey] = [text(body.keep, 60), text(body.gone, 60)];
  if (!KEY.test(keepKey) || !KEY.test(goneKey) || !keepKey.startsWith('user:') || keepKey === goneKey) return json(400, { error: 'invalid_pair' });
  const keep = await accountOfKey(deps, ctx, keepKey);
  if ('response' in keep) return keep.response;
  const notice = (to: string, name: string, key: string, paragraphs: string[]) =>
    accountNotice(to, name, ctx.event.name, key, 'Seus cadastros foram reunidos', paragraphs, loginUrl(deps, ctx));

  if (goneKey.startsWith('registration:')) {
    const id = goneKey.slice('registration:'.length);
    const registration = (await deps.store.listRegistrations(ctx.event.id)).find((r) => r.id === id);
    // Only a registration of this edition: the panel of one edition does not reach into another.
    if (!registration) return json(404, { error: 'registration_not_found' });
    const result = await deps.store.consolidateRegistration(id, keep.account.id, ctx.user.id, deps.now());
    if ('refused' in result) return json(REFUSAL_STATUS[result.refused], { error: result.refused });
    await audit(deps, ctx, 'registration.consolidate', 'pre_registration', id, { userId: keep.account.id, email: keep.account.email, registrationEmail: result.email, emailKept: result.emailKept });
    const text1 = `A organização do ${ctx.event.name} reuniu a inscrição feita com o e-mail ${registration.email} à conta de ${keep.account.email}. A inscrição e o pagamento aparecem nessa conta.`;
    await sendThroughOutbox(
      [...new Set([keep.account.email.toLowerCase(), registration.email.toLowerCase()])].map((to) =>
        notice(to, keep.account.fullName, `consolidate-registration:${id}:${to}`, [text1, `Para entrar no site, use ${keep.account.email}.`]),
      ),
      deps,
      deps.now(),
    );
    await notifyUsers([{ userId: keep.account.id, eventId: ctx.event.id, kind: 'account.updated', data: {} }], deps);
    return json(200, { ok: true });
  }

  // Nobody removes the account they are logged in with.
  if (goneKey === `user:${ctx.user.id}`) return json(409, { error: 'cannot_remove_self' });
  const gone = await accountOfKey(deps, ctx, goneKey);
  if ('response' in gone) return gone.response;
  const result = await deps.store.consolidateAccounts(keep.account.id, gone.account.id, ctx.user.id, deps.now());
  if ('refused' in result) return json(REFUSAL_STATUS[result.refused], { error: result.refused });
  await audit(deps, ctx, 'account.consolidate', 'user', keep.account.id, {
    email: keep.account.email,
    gone: {
      id: result.gone.id,
      email: result.gone.email,
      fullName: result.gone.fullName,
      confirmed: result.gone.confirmed,
      document: maskedDocument(result.gone.cpf, result.gone.passport, result.gone.country),
    },
    emails: result.emails,
    moved: result.moved,
  });
  const text2 = `A organização do ${ctx.event.name} reuniu as contas de ${keep.account.email} e ${gone.account.email} em uma só. Trabalhos, inscrição, pagamentos e papéis estão agora na conta de ${keep.account.email}.`;
  await sendThroughOutbox(
    [...new Set([keep.account.email.toLowerCase(), gone.account.email.toLowerCase()])].map((to) =>
      notice(to, keep.account.fullName, `consolidate-account:${gone.account.id}:${to}`, [text2, `Para entrar no site, use a senha da conta de ${keep.account.email}. A senha da outra conta deixa de valer.`]),
    ),
    deps,
    deps.now(),
  );
  // An address that came unconfirmed gets its link right away (#422): until it is used the address claims nothing.
  const links: OutboxMail[] = [];
  for (const address of result.emails.filter((e) => !e.counts)) {
    const mail = await emailConfirmMail(deps, ctx, keep.account, address.email);
    if (mail) links.push(mail);
  }
  if (links.length) await sendThroughOutbox(links, deps, deps.now());
  await notifyUsers([{ userId: keep.account.id, eventId: ctx.event.id, kind: 'account.updated', data: {} }], deps);
  return json(200, { ok: true, moved: result.moved });
}

export const DUPLICATE_REASON = 'Duplicada: a pessoa tem outra inscrição nesta edição, na conta';

/**
 * A second registration of someone whose account already has one (#413): nothing was paid for
 * it, so it is removed as a duplicate (soft delete, ADR-006: it can be restored) and its
 * address is kept in the account's list (ADR-011), so nothing the person gave is lost.
 */
async function duplicateKeepEmail(request: Request, deps: AdminDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const ctx = await context(request, deps, body.eventSlug, 'ADMIN');
  if ('response' in ctx) return ctx.response;
  const [keepKey, goneKey] = [text(body.keep, 60), text(body.gone, 60)];
  if (!KEY.test(keepKey) || !KEY.test(goneKey) || !keepKey.startsWith('user:') || !goneKey.startsWith('registration:')) return json(400, { error: 'invalid_pair' });
  const keep = await accountOfKey(deps, ctx, keepKey);
  if ('response' in keep) return keep.response;
  const account = keep.account;
  const registrations = await deps.store.listRegistrations(ctx.event.id);
  const registration = registrations.find((r) => r.id === goneKey.slice('registration:'.length) && !r.deletedAt);
  if (!registration) return json(404, { error: 'registration_not_found' });
  if (registration.userId) return json(409, { error: 'registration_taken' });
  // Without a registration of its own the account takes this one: that is the join, not this.
  if (!registrations.some((r) => r.userId === account.id && !r.deletedAt)) return json(409, { error: 'not_a_second_registration' });
  // Money received, on its way, or a decision of the organisers on it: not removed from here.
  if (registration.manualStatus || paymentState(registration) !== 'UNPAID') return json(409, { error: 'registration_not_unpaid' });
  const email = registration.email.toLowerCase();
  const own = [account.email.toLowerCase(), ...account.otherEmails];
  if (!own.includes(email)) {
    const holder = await deps.store.findUserByEmail(email);
    if (holder && holder.id !== account.id) return json(409, { error: 'email_in_use' });
    // A paper that lists both addresses would have the person twice.
    for (const address of own) {
      if (await deps.store.shareAPaper(address, email)) return json(409, { error: 'email_in_paper' });
    }
  }
  const now = deps.now();
  await deps.store.patchRegistration(registration.id, { deletedAt: now.toISOString(), deletedBy: ctx.user.id, deletedReason: DUPLICATE_REASON });
  let emailKept = own.includes(email);
  if (!emailKept) {
    try {
      await deps.store.addEmail(account.id, email, ctx.user.id, now);
      emailKept = true;
    } catch (error) {
      // Someone took the address in between: the registration is removed, the address is not kept.
      if (!(error instanceof AccountConflictError)) throw error;
    }
  }
  await audit(deps, ctx, 'registration.duplicate_remove', 'pre_registration', registration.id, { userId: account.id, email: account.email, registrationEmail: email, emailKept, reason: DUPLICATE_REASON });
  await sendThroughOutbox(
    [...new Set([account.email.toLowerCase(), email])].map((to) =>
      accountNotice(to, account.fullName, ctx.event.name, `duplicate-registration:${registration.id}:${to}`, 'Uma inscrição duplicada foi removida', [
        `Você tinha duas inscrições no ${ctx.event.name}. A organização removeu a que foi feita com o e-mail ${email}, que não estava paga. A inscrição da sua conta continua valendo.`,
        emailKept ? `O endereço ${email} foi guardado na sua conta. Você continua entrando no site com ${account.email}.` : `Você continua entrando no site com ${account.email}.`,
      ], loginUrl(deps, ctx)),
    ),
    deps,
    now,
  );
  await notifyUsers([{ userId: account.id, eventId: ctx.event.id, kind: 'account.updated', data: {} }], deps);
  return json(200, { ok: true, emailKept });
}

async function memberChange(request: Request, deps: AdminDeps, add: boolean): Promise<Response> {
  const body = await readJsonObject(request);
  const ctx = await context(request, deps, body.eventSlug);
  if ('response' in ctx) return ctx.response;
  const role = ROLES.find((r) => r === body.role);
  if (!role) return json(400, { error: 'invalid_role' });
  const email = text(body.email, 200).toLowerCase();
  const owner = await isOwner(deps, ctx.user.id);
  // An administrator does not remove their own administrator role: the edition must not be left without
  // one by accident. The owner may (#277): they stand as administrator everywhere, with or without it.
  if (!add && role === 'ADMIN' && ctx.role === 'ADMIN' && !owner && email === ctx.user.email) return json(409, { error: 'cannot_remove_self' });
  if (!grantable(ctx.role, owner).includes(role)) {
    return json(403, { error: ctx.role === 'ADMIN' ? 'owner_only' : 'admin_only' });
  }
  if (!isEmail(email)) return json(400, { error: 'invalid_email' });

  const account = await deps.store.findUserByEmail(email);
  if (add) {
    if (account) await deps.store.addMember(ctx.event.id, account.id, role, ctx.user.id);
    else await deps.store.addInvite(ctx.event.id, email, role, ctx.user.id);
  } else {
    if (account) await deps.store.removeMember(ctx.event.id, account.id, role);
    await deps.store.removeInvite(ctx.event.id, email, role);
    // Someone who is no longer a reviewer keeps no paper to review, nor the way into its file (#232).
    if (account && role === 'REVIEWER') {
      const notices = [];
      for (const id of await deps.store.unassignReviewerEverywhere(ctx.event.id, account.id)) {
        await settleStatus(deps, id, deps.now());
        const paper = await deps.store.findSubmission(id);
        if (paper) {
          notices.push({ userId: account.id, eventId: ctx.event.id, kind: 'review.unassigned', data: { number: paper.number, title: paper.title } });
        }
      }
      // Told once per paper, the same as when taken off by hand (#242).
      await notifyUsers(notices, deps);
    }
  }
  await audit(deps, ctx, add ? 'member.add' : 'member.remove', 'event_member', account?.id ?? null, { email, role, invited: add && !account });

  if (add) {
    const url = `${deps.siteUrl.replace(/\/+$/, '')}/${encodeURIComponent(ctx.event.slug)}/${account ? 'minha-area' : 'conta/criar'}`;
    const roleName = { ADMIN: 'Administrador', ORGANIZER: 'Organizador', REVIEWER: 'Avaliador' }[role];
    const mail: OutboxMail = {
      to: email,
      dedupeKey: `member:${ctx.event.id}:${email}:${role}:${deps.now().getTime()}`,
      subject: `Você agora é ${roleName} no site do ${ctx.event.name}`,
      ...layoutEmail({
        greeting: account ? `Olá, ${firstName(account.fullName)}.` : 'Olá.',
        paragraphs: [
          `Você recebeu o papel de ${roleName} no sistema de submissões do ${ctx.event.name}.`,
          account
            ? 'Entre no site para ver o que esse papel permite. O acesso aparece em Minha área.'
            : 'Para usar esse papel, crie sua conta no site com este mesmo e-mail. O acesso aparece em Minha área assim que a conta for criada.',
        ],
        linkLabel: account ? 'Abrir Minha área' : 'Criar minha conta',
        link: url,
        signature: `Comissão organizadora do ${ctx.event.name}`,
      }),
    };
    await sendThroughOutbox([mail], deps, deps.now());
    if (account) {
      await notifyUsers([{ userId: account.id, eventId: ctx.event.id, kind: 'member.added', data: { role } }], deps);
    }
  }
  return json(200, { ok: true, invited: add && !account });
}

// ───────────────────────────── Requests to bring a registration into an account (#209) ─────────────────────────────

async function linkRequests(request: Request, deps: AdminDeps): Promise<Response> {
  const ctx = await context(request, deps, slugOf(request), 'ADMIN');
  if ('response' in ctx) return ctx.response;
  return json(200, { requests: await deps.store.listPendingLinks(ctx.event.id) });
}

async function linkDecide(request: Request, deps: AdminDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const ctx = await context(request, deps, body.eventSlug, 'ADMIN');
  if ('response' in ctx) return ctx.response;
  const pending = await deps.store.findPendingLink(text(body.id, 40));
  if (!pending || pending.eventId !== ctx.event.id) return json(404, { error: 'request_not_found' });
  const approve = body.approve === true;
  const now = deps.now();
  if (approve) {
    const linked = !pending.registrationDeleted && (await deps.store.linkRegistration(pending.registrationId, pending.accountId));
    if (!linked) return json(409, { error: 'cannot_link' });
  }
  await deps.store.decideLink(pending.id, approve ? 'CONFIRMED' : 'REJECTED', ctx.user.id, now);
  await audit(deps, ctx, approve ? 'link.approve' : 'link.reject', 'pre_registration', pending.registrationId, { accountId: pending.accountId });
  await notifyUsers(
    [{ userId: pending.accountId, eventId: ctx.event.id, kind: approve ? 'link.approved' : 'link.rejected', data: {} }],
    deps,
  );
  return json(200, { ok: true });
}

// ───────────────────────────── Announcements (#221) ─────────────────────────────

export const ANNOUNCEMENTS_PER_HOUR = 10;
const SUBJECT = { min: 5, max: 150 };
const BODY = { min: 10, max: 5000 };

/** The people of a group, once each, by e-mail. "all" is every group together. */
function audienceOf(groups: Record<Exclude<Audience, 'all'>, Person[]>, audience: Audience): Person[] {
  const lists = audience === 'all' ? Object.values(groups) : [groups[audience]];
  const seen = new Map<string, Person>();
  for (const person of lists.flat()) {
    const known = seen.get(person.email);
    // Keep the entry that has a name.
    if (!known || (!known.fullName && person.fullName)) seen.set(person.email, person);
  }
  return [...seen.values()];
}

/** How many people each group has right now, so the screen can say it before sending. */
async function audiences(request: Request, deps: AdminDeps): Promise<Response> {
  const ctx = await context(request, deps, slugOf(request));
  if ('response' in ctx) return ctx.response;
  const groups = await deps.store.listAudiences(ctx.event.id);
  return json(200, {
    counts: Object.fromEntries(AUDIENCES.map((a) => [a, audienceOf(groups, a).length])),
  });
}

async function announce(request: Request, deps: AdminDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const ctx = await context(request, deps, body.eventSlug);
  if ('response' in ctx) return ctx.response;
  const audience = AUDIENCES.find((a) => a === body.audience);
  if (!audience) return json(400, { error: 'invalid_audience' });
  const subject = text(body.subject, SUBJECT.max + 1);
  if (subject.length < SUBJECT.min || subject.length > SUBJECT.max) return json(400, { error: 'invalid_subject' });
  const message = typeof body.body === 'string' ? body.body.replace(/\r\n/g, '\n').trim() : '';
  if (message.length < BODY.min || message.length > BODY.max) return json(400, { error: 'invalid_body' });
  const now = deps.now();
  if ((await deps.store.countAnnouncementsSince(ctx.user.id, new Date(now.getTime() - 3600_000))) >= ANNOUNCEMENTS_PER_HOUR) {
    return json(429, { error: 'too_many_attempts' });
  }
  // An announcement written by a test account only reaches test addresses (#255).
  const everyone = audienceOf(await deps.store.listAudiences(ctx.event.id), audience);
  const people = isTestAddress(ctx.user.email) ? everyone.filter((p) => isTestAddress(p.email)) : everyone;
  if (people.length === 0) return json(400, { error: 'no_recipients' });

  const id = await deps.store.insertAnnouncement({
    eventId: ctx.event.id,
    senderId: ctx.user.id,
    audience,
    subject,
    body: message,
    recipients: people.map((p) => p.email),
    now,
  });
  await audit(deps, ctx, 'announcement.send', 'announcement', id, { audience, recipients: people.length });

  // From here on nothing fails the request: the announcement is recorded, and the
  // e-mails wait in the outbox for the background job, which sends them in batches.
  let sentNow = 0;
  let settled = 0;
  try {
    const url = `${deps.siteUrl.replace(/\/+$/, '')}/${encodeURIComponent(ctx.event.slug)}/notificacoes`;
    const paragraphs = message.split(/\n{2,}/).map((p) => p.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
    const mails: OutboxMail[] = people.map((person) => ({
      to: person.email,
      dedupeKey: `announcement:${id}:${person.email}`,
      subject: `${subject} (${ctx.event.name})`,
      ...layoutEmail({
        greeting: person.fullName ? `Olá, ${firstName(person.fullName)}.` : 'Olá.',
        paragraphs: [
          ...paragraphs,
          `Você recebe este comunicado porque está inscrito, enviou trabalho ou participa da organização do ${ctx.event.name}.`,
        ],
        linkLabel: 'Ver no site',
        link: url,
        signature: `Comissão organizadora do ${ctx.event.name}`,
      }),
    }));
    await deps.outbox.enqueueOutboxBulk(mails);
    const accounts = await deps.store.findAccounts(people.map((p) => p.email));
    await notifyUsers(
      accounts.map((a) => ({ userId: a.id, eventId: ctx.event.id, kind: 'announcement', data: { subject, body: message } })),
      deps,
    );
    // Sent now, while the person waits (#281): the background job seldom runs (#273), and an
    // announcement that leaves hours later is not what "send" means. What does not fit stays queued.
    const delivered = await deliverWithin(deps, deps.now, ANNOUNCEMENT_SEND_MS, deps.clock);
    sentNow = delivered.sent;
    settled = delivered.sent + delivered.skipped;
  } catch (error) {
    deps.log('announcement_delivery_failed', { announcementId: id, error: error instanceof Error ? error.message : 'unknown' });
  }
  // `waiting`: still in the queue for the background job (or never mailed, like a test address, when 0).
  return json(201, { ok: true, recipients: people.length, sentNow, waiting: Math.max(0, people.length - settled) });
}

async function announcements(request: Request, deps: AdminDeps): Promise<Response> {
  const ctx = await context(request, deps, slugOf(request));
  if ('response' in ctx) return ctx.response;
  return json(200, { announcements: await deps.store.listAnnouncements(ctx.event.id) });
}

// ───────────────────────────── Router ─────────────────────────────

type Handler = (request: Request, deps: AdminDeps) => Promise<Response>;

const ROUTES: Record<string, Partial<Record<string, Handler>>> = {
  registrations: { GET: registrations },
  'registration-create': { POST: registrationCreate },
  'registration-status': { POST: registrationStatus },
  'registration-delete': { POST: registrationDelete },
  'registration-restore': { POST: registrationRestore },
  remind: { POST: remind },
  submissions: { GET: submissions },
  'submissions-close': { POST: (request, deps) => submissionsSwitch(request, deps, true) },
  'submissions-reopen': { POST: (request, deps) => submissionsSwitch(request, deps, false) },
  'reviewer-assign': { POST: (request, deps) => reviewerChange(request, deps, true) },
  'reviewer-unassign': { POST: (request, deps) => reviewerChange(request, deps, false) },
  members: { GET: members },
  'account-update': { POST: accountUpdate },
  'account-password-link': { POST: accountPasswordLink },
  'account-confirm-link': { POST: accountConfirmLink },
  'account-email-add': { POST: accountEmailAdd },
  'account-email-remove': { POST: accountEmailRemove },
  'account-email-confirm-link': { POST: accountEmailConfirmLink },
  duplicates: { GET: duplicates },
  'duplicate-dismiss': { POST: duplicateDismiss },
  'duplicate-consolidate': { POST: duplicateConsolidate },
  'duplicate-keep-email': { POST: duplicateKeepEmail },
  'account-password-set': { POST: accountPasswordSet },
  'member-add': { POST: (request, deps) => memberChange(request, deps, true) },
  'member-remove': { POST: (request, deps) => memberChange(request, deps, false) },
  'link-requests': { GET: linkRequests },
  'link-decide': { POST: linkDecide },
  audiences: { GET: audiences },
  announce: { POST: announce },
  announcements: { GET: announcements },
  ...REFUND_ROUTES,
};

/** One Vercel function serves the organisation area: `/api/v1/admin/<action>`. */
export async function handleAdmin(request: Request, action: string, deps: AdminDeps | null): Promise<Response> {
  const route = ROUTES[action];
  if (!route) return json(404, { error: 'not_found' });
  const handler = route[request.method.toUpperCase()];
  if (!handler) return json(405, { error: 'method_not_allowed' });
  if (!deps) return json(503, { error: 'admin_unavailable' });
  try {
    return await handler(request, deps);
  } catch (error) {
    deps.log('admin_request_failed', { action, error: error instanceof Error ? error.message : 'unknown' });
    return json(500, { error: 'server_error' });
  }
}

/**
 * Tells the organisers of the edition about a new registration, by e-mail and in
 * the site (#219). Called once per registration, by the form's own notice.
 */
export async function announceRegistration(
  registration: { id: string; eventId: string; eventSlug: string; fullName: string; category: string; email?: string },
  deps: Pick<AdminDeps, 'store' | 'outbox' | 'mailer' | 'log' | 'siteUrl'>,
  now: Date,
): Promise<void> {
  // A test registration is announced to test organisers only (#255).
  const organisers = audienceFor(
    registration.email ? [registration.email] : [],
    (await deps.store.listMembers(registration.eventId)).filter((m) => m.role !== 'REVIEWER'),
  );
  const unique = [...new Map(organisers.map((o) => [o.userId, o])).values()];
  if (unique.length === 0) return;
  const event = await deps.store.findEvent(registration.eventSlug);
  const eventName = event?.name ?? 'SIEAmB';
  const categories: Record<string, string> = {
    ESTUDANTE_GRADUACAO: 'Estudante de graduação',
    ESTUDANTE_POS: 'Estudante de pós-graduação',
    PROFISSIONAL: 'Profissional',
  };
  const url = `${deps.siteUrl.replace(/\/+$/, '')}/${encodeURIComponent(registration.eventSlug)}/painel`;
  await sendThroughOutbox(
    unique.map((o) => ({
      to: o.email,
      dedupeKey: `registration:${registration.id}:organiser:${o.userId}`,
      subject: `Nova inscrição: ${registration.fullName}`,
      ...layoutEmail({
        greeting: `Olá, ${firstName(o.fullName)}.`,
        paragraphs: [
          `${registration.fullName} fez a inscrição no ${eventName}.`,
          `Categoria: ${categories[registration.category] ?? registration.category}. O pagamento ainda não foi feito; a lista de inscrições mostra a situação de cada uma.`,
        ],
        linkLabel: 'Abrir a lista de inscrições',
        link: url,
        signature: `Sistema de inscrições do ${eventName}`,
      }),
    })),
    deps,
    now,
  );
  await notifyUsers(
    unique.map((o) => ({
      userId: o.userId,
      eventId: registration.eventId,
      kind: 'organiser.registration.new',
      data: { fullName: registration.fullName },
    })),
    deps,
  );
}
