import { createHash, randomBytes } from 'node:crypto';
import {
  hasDocument,
  isPassportCountry,
  isValidCpf,
  isValidPassport,
  normalizeCpf,
  normalizePassport,
  readDocument,
  type PersonDocument,
} from '../core/document';
import { normaliseName } from '../core/names';
import { deliverOutboxJob, type OutboxStore } from '../core/outbox';
import { emailLocale } from '../payments/emailTemplates';
import { json, readJsonObject, type Log } from '../payments/http';
import { firstName, isSendableEmail, type Mailer } from '../payments/notifications';
import type { AuthGateway, AuthUser } from './auth';
import { EMAIL_CONFIRM_TTL_MS, emailConfirmHash, emailConfirmUrl, newEmailConfirmToken } from './emailConfirm';
import { maskEmail, renderAccountEmail, type AccountEmailKind } from './emails';
import {
  DocumentInUseError,
  type AccountStore,
  type EventRef,
  type OwnRegistration,
  type Profile,
  type ProfilePatch,
} from './store';

export interface AccountDeps {
  store: AccountStore;
  auth: AuthGateway;
  /** Absent when no sender is configured: the request still answers, nothing is mailed. */
  mailer?: Mailer;
  /**
   * Where an e-mail is recorded before it is sent (#388), so one that fails is retried by
   * the scheduled job and one that left can be found later. Absent: sent once, as before.
   */
  outbox?: OutboxStore;
  siteUrl: string;
  log: Log;
  now: () => Date;
  /** Mixed into the rate-limit keys, so the counters table never holds an address or an IP. */
  pepper: string;
}

const HOUR = 3600;
const DAY = 24 * HOUR;

/** How many attempts fit in a window, per purpose. */
export const LIMITS = {
  signupPerEmail: { window: HOUR, max: 3 },
  recoverPerEmail: { window: HOUR, max: 3 },
  // Only reached after the login service refused the address as typed (#416).
  loginPerEmail: { window: HOUR, max: 10 },
  // Generous on purpose: a whole campus can sit behind one address. The limits per
  // e-mail address above are what stop someone hammering one person.
  perIp: { window: HOUR, max: 120 },
  checkPerIp: { window: HOUR, max: 30 },
  // "This document already has an account" is always said; the masked address that goes
  // with it is what could be collected, so it is what is rationed (ADR-010, decision 3).
  documentHintPerIp: { window: HOUR, max: 10 },
  documentHintPerDocument: { window: DAY, max: 5 },
  linkPerUser: { window: DAY, max: 5 },
  profilePerUser: { window: HOUR, max: 20 },
  // The link that confirms a second address, asked for by the person (#422).
  emailConfirmPerAddress: { window: HOUR, max: 3 },
  // Addresses the person adds to their own account (#437).
  emailAddPerUser: { window: HOUR, max: 5 },
} as const;

/** How many addresses of one account can wait for confirmation at once (#437). */
export const MAX_WAITING_EMAILS = 3;

export const LINK_REQUEST_TTL_MS = 48 * HOUR * 1000;
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 200;

const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
export const isEmail = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 200 && EMAIL.test(value);

export const text = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

/** The caller's address as Vercel reports it; one shared bucket when it is missing. */
export function clientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || request.headers.get('x-real-ip')?.trim() || 'unknown';
}

async function allowed(
  deps: AccountDeps,
  purpose: string,
  value: string,
  limit: { window: number; max: number },
): Promise<boolean> {
  return deps.store.hitRateLimit(
    sha256(`${deps.pepper}:${purpose}:${value}`),
    limit.window,
    limit.max,
  );
}

async function eventFor(deps: AccountDeps, slug: unknown): Promise<EventRef | null> {
  const wanted = text(slug, 40);
  return (wanted ? await deps.store.findEvent(wanted) : null) ?? (await deps.store.currentEvent());
}

const site = (deps: AccountDeps) => deps.siteUrl.replace(/\/+$/, '');

/**
 * Never throws. The e-mail is recorded in the outbox and tried right away (#388): one that
 * fails now is retried by the scheduled job, and the row stays as the record that it left.
 * When it cannot be recorded it is still sent, once, because the link matters more than the record.
 */
async function send(
  deps: AccountDeps,
  kind: AccountEmailKind,
  to: string,
  locale: string,
  data: Parameters<typeof renderAccountEmail>[2],
): Promise<void> {
  const mailer = deps.mailer;
  if (!mailer) return deps.log('account_email_skipped', { kind, reason: 'no_mailer' });
  if (!isSendableEmail(to)) return deps.log('account_email_skipped', { kind, reason: 'test_address' });
  const mail = { to, ...renderAccountEmail(kind, locale, data) };
  if (deps.outbox) {
    try {
      const now = deps.now();
      // The key says which kind and when, never the address: the row already has it.
      const dedupeKey = `account-${kind}:${sha256(`${deps.pepper}:${to}`).slice(0, 16)}:${now.getTime()}`;
      const job = await deps.outbox.enqueueOutbox({ ...mail, dedupeKey });
      // Null: the very same e-mail was recorded this instant, and that one is being sent.
      if (!job) return deps.log('account_email_skipped', { kind, reason: 'duplicate' });
      const outcome = await deliverOutboxJob(job, { outbox: deps.outbox, mailer, log: deps.log }, now);
      if (outcome === 'sent') return deps.log('account_email_sent', { kind, emailId: job.id });
      // Recorded and not sent: the scheduled job tries again.
      return deps.log('account_email_failed', { kind, emailId: job.id, outcome, retry: true });
    } catch (error) {
      deps.log('account_email_unrecorded', { kind, error: error instanceof Error ? error.name : 'unknown' });
    }
  }
  try {
    await mailer.send(mail);
    deps.log('account_email_sent', { kind });
  } catch (error) {
    deps.log('account_email_failed', { kind, error: error instanceof Error ? error.name : 'unknown', retry: false });
  }
}

// ───────────────────────────── Public: create account, recover ─────────────────────────────

/**
 * Starts an account for an address. The answer is the same whether the address
 * is new, unconfirmed or already has an account, and whether the e-mail could be
 * sent or not, so the form cannot be used to learn who has an account.
 */
/**
 * A page of this edition to go on to after the account exists, or null. Only a plain
 * path under the edition: no other site, no query, nothing that is not letters,
 * digits, dashes and slashes.
 */
export function nextPath(value: unknown, eventSlug: string | undefined): string | null {
  if (typeof value !== 'string' || !eventSlug || value.length > 200) return null;
  if (!/^\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/.test(value)) return null;
  return value.startsWith(`/${eventSlug}/`) ? value : null;
}

async function signup(request: Request, deps: AccountDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const email = text(body.email, 200).toLowerCase();
  const fullName = text(body.fullName, 150);
  if (!isEmail(email)) return json(400, { error: 'invalid_email' });
  if (fullName.length < 3) return json(400, { error: 'invalid_name' });
  // An account says who the person is from its first day (ADR-010): a CPF, a passport, or both.
  const read = readDocument(body);
  if ('problem' in read) return json(400, { error: read.problem });
  if (
    !(await allowed(deps, 'ip', clientIp(request), LIMITS.perIp)) ||
    !(await allowed(deps, 'signup', email, LIMITS.signupPerEmail))
  ) {
    return json(429, { error: 'too_many_attempts' });
  }
  // One account per document. This is said outright, unlike who has an account by address.
  const holder = await documentHolder(deps, read.document, email);
  if (holder) return inUse(request, deps, holder);

  const event = await eventFor(deps, body.eventSlug);
  const locale = emailLocale(text(body.locale, 10));
  const slug = encodeURIComponent(event?.slug ?? '');
  const base = { firstName: firstName(fullName), eventName: event?.name ?? 'SIEAmB' };
  // Where the person was going when the site asked for an account (#246): it rides on the link,
  // so it survives the e-mail being opened in another browser or on another device.
  const next = nextPath(body.next, event?.slug);
  const onward = next ? `&next=${encodeURIComponent(next)}` : '';
  try {
    // An address that is already in someone's list is theirs (ADR-011): no second account is
    // made of it, and the mailbox is told the same as for an address already in use.
    const start = (await deps.store.findSecondaryEmailOwner(email)) ? { kind: 'exists' as const } : await deps.auth.startSignup(email, fullName);
    if (start.kind === 'link') {
      // The document waits for whoever confirms the address, who will see it and may correct
      // it before it is theirs. Until then it reserves nothing.
      await deps.store.saveSignupDocument(email, read.document);
      await send(deps, 'confirm', email, locale, {
        ...base,
        url: `${site(deps)}/${slug}/conta/confirmar?token_hash=${encodeURIComponent(start.tokenHash)}&type=signup${onward}`,
      });
    } else {
      await send(deps, 'exists', email, locale, {
        ...base,
        url: `${site(deps)}/${slug}/conta/entrar${next ? `?next=${encodeURIComponent(next)}` : ''}`,
      });
    }
  } catch (error) {
    deps.log('account_signup_failed', { error: error instanceof Error ? error.message : 'unknown' });
  }
  return json(202, { ok: true });
}

async function recover(request: Request, deps: AccountDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const email = text(body.email, 200).toLowerCase();
  if (!isEmail(email)) return json(400, { error: 'invalid_email' });
  if (
    !(await allowed(deps, 'ip', clientIp(request), LIMITS.perIp)) ||
    !(await allowed(deps, 'recover', email, LIMITS.recoverPerEmail))
  ) {
    return json(429, { error: 'too_many_attempts' });
  }

  const event = await eventFor(deps, body.eventSlug);
  const locale = emailLocale(text(body.locale, 10));
  try {
    // Typed with a second address of the account (ADR-011): the link is for the account, and it
    // goes to the address typed, which is the person's.
    const start = await deps.auth.startRecovery(await loginAddressOf(deps, email));
    if (start) {
      await send(deps, 'recovery', email, locale, {
        firstName: '',
        eventName: event?.name ?? 'SIEAmB',
        url: `${site(deps)}/${encodeURIComponent(event?.slug ?? '')}/conta/nova-senha?token_hash=${encodeURIComponent(start.tokenHash)}&type=recovery`,
      });
    }
  } catch (error) {
    deps.log('account_recover_failed', { error: error instanceof Error ? error.message : 'unknown' });
  }
  return json(202, { ok: true });
}

/** The address the account logs in with, when the one given is a confirmed second address of it (ADR-011); otherwise the one given. */
async function loginAddressOf(deps: AccountDeps, email: string): Promise<string> {
  const owner = await deps.store.findSecondaryEmailOwner(email);
  return (owner ? (await deps.store.listEmails(owner))[0] : null) ?? email;
}

/**
 * Logging in with a second address of the account (#416). The screen asks the login service
 * first; it comes here when that address is not a login. The password is checked against the
 * account that holds the address, and the answer for anything else is the one an unknown
 * address gets: nothing says which address is the login before the right password is given.
 */
async function login(request: Request, deps: AccountDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const email = text(body.email, 200).toLowerCase();
  const password = typeof body.password === 'string' ? body.password.slice(0, 200) : '';
  if (!isEmail(email) || !password) return json(401, { error: 'invalid_credentials' });
  if (!(await allowed(deps, 'ip', clientIp(request), LIMITS.perIp)) || !(await allowed(deps, 'login', email, LIMITS.loginPerEmail))) {
    return json(429, { error: 'too_many_attempts' });
  }
  const address = await loginAddressOf(deps, email);
  if (address === email) return json(401, { error: 'invalid_credentials' });
  const session = await deps.auth.signIn(address, password);
  if (!session) return json(401, { error: 'invalid_credentials' });
  return json(200, session);
}

// ───────────────────────────── Logged in ─────────────────────────────

const bearer = (request: Request): string | null => {
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match ? match[1]! : null;
};

/** The logged-in person with a confirmed e-mail, or the response that says why not. */
export async function authenticate(
  request: Request,
  deps: Pick<AccountDeps, 'auth'>,
): Promise<{ user: AuthUser } | { response: Response }> {
  const token = bearer(request);
  if (!token) return { response: json(401, { error: 'not_logged_in' }) };
  const user = await deps.auth.userFromToken(token);
  if (!user) return { response: json(401, { error: 'not_logged_in' }) };
  // Everything an account can see is tied to its address: an unconfirmed one sees nothing.
  if (!user.emailConfirmed) return { response: json(403, { error: 'email_not_confirmed' }) };
  return { user };
}

export type RegistrationState = 'PAID' | 'PENDING' | 'UNPAID' | 'REFUNDED' | 'CANCELLED';

export function registrationState(registration: Pick<OwnRegistration, 'manualStatus' | 'payments'>): RegistrationState {
  // What an administrator decided wins over the payment (#219).
  if (registration.manualStatus === 'CANCELLED') return 'CANCELLED';
  if (registration.manualStatus === 'CONFIRMED' || registration.manualStatus === 'EXEMPT') return 'PAID';
  const statuses = registration.payments.map((p) => p.status);
  if (statuses.includes('APPROVED')) return 'PAID';
  if (statuses.includes('PENDING')) return 'PENDING';
  // Refunded (ADR-013): the fee went back and is not owed again, so there is no pay link.
  if (statuses.includes('REFUNDED')) return 'REFUNDED';
  return 'UNPAID';
}

/** The document of an account; the country only counts next to a passport. */
const documentOf = (profile: Profile): PersonDocument => ({
  cpf: profile.cpf,
  passport: profile.passport,
  country: profile.passport ? profile.country : null,
});

type InUse = { error: 'cpf_in_use' | 'passport_in_use'; email: string; key: string };

/** Another account, under another address, that already holds one of these documents. */
async function documentHolder(deps: AccountDeps, document: PersonDocument, email: string): Promise<InUse | null> {
  const others = (await deps.store.findAccountsByDocument(document)).filter((a) => a.email !== email);
  const byCpf = document.cpf ? others.find((a) => a.cpf === document.cpf) : undefined;
  if (byCpf) return { error: 'cpf_in_use', email: byCpf.email, key: `cpf:${document.cpf}` };
  const byPassport = document.passport
    ? others.find((a) => a.passport === document.passport && a.country === document.country)
    : undefined;
  return byPassport
    ? { error: 'passport_in_use', email: byPassport.email, key: `passport:${document.country}:${document.passport}` }
    : null;
}

/** "Already registered", with the masked address of that account while the hints last. */
async function inUse(request: Request, deps: AccountDeps, holder: InUse): Promise<Response> {
  const hint =
    (await allowed(deps, 'document-hint-ip', clientIp(request), LIMITS.documentHintPerIp)) &&
    (await allowed(deps, 'document-hint', holder.key, LIMITS.documentHintPerDocument));
  return json(409, { error: holder.error, ...(hint ? { maskedEmail: maskEmail(holder.email) } : {}) });
}

/**
 * What a request adds to the document of an account (ADR-010, decision 5): each kind is
 * given once. A kind the account already has must come as it is, or not at all; a kind it
 * lacks is checked and taken. Returns the fields to write, or the refusal.
 */
function documentPatch(
  profile: Profile,
  body: Record<string, unknown>,
): { patch: Pick<ProfilePatch, 'cpf' | 'passport' | 'country'>; added: PersonDocument } | { error: string; status: number } {
  const cpf = normalizeCpf(body.cpf);
  const passport = normalizePassport(body.passport);
  const country = text(body.country, 2).toUpperCase();
  const patch: Pick<ProfilePatch, 'cpf' | 'passport' | 'country'> = {};
  if (cpf) {
    if (profile.cpf) {
      if (cpf !== profile.cpf) return { error: 'document_locked', status: 409 };
    } else {
      if (!isValidCpf(cpf)) return { error: 'invalid_cpf', status: 400 };
      patch.cpf = cpf;
    }
  }
  if (passport) {
    if (profile.passport) {
      if (passport !== profile.passport || country !== profile.country) return { error: 'document_locked', status: 409 };
    } else {
      if (!isValidPassport(passport)) return { error: 'invalid_passport', status: 400 };
      if (!isPassportCountry(country)) return { error: 'invalid_country', status: 400 };
      patch.passport = passport;
      patch.country = country;
    }
  }
  return { patch, added: { cpf: patch.cpf ?? null, passport: patch.passport ?? null, country: patch.country ?? null } };
}

/** Writes a profile change; a document another account holds comes back as the refusal to send. */
async function writeProfile(
  request: Request,
  deps: AccountDeps,
  user: AuthUser,
  patch: ProfilePatch,
  added: PersonDocument,
): Promise<Response | null> {
  if (Object.keys(patch).length === 0) return null;
  if (hasDocument(added)) {
    const holder = await documentHolder(deps, added, user.email);
    if (holder) return inUse(request, deps, holder);
  }
  try {
    await deps.store.updateProfile(user.id, patch);
  } catch (error) {
    if (!(error instanceof DocumentInUseError)) throw error;
    // Someone took it between the look and the write: say which, if it can still be told.
    const holder = await documentHolder(deps, added, user.email);
    return holder ? inUse(request, deps, holder) : json(409, { error: 'document_in_use' });
  }
  // It is the account's now; nothing is left waiting under the address.
  if (hasDocument(added)) await deps.store.deleteSignupDocument(user.email).catch(() => undefined);
  return null;
}

async function describe(user: AuthUser, deps: AccountDeps): Promise<Record<string, unknown>> {
  // A registration made with this confirmed address is the person's own, and so is a
  // role that was given to the address before it had an account (#219).
  // The same for every other address that is the person's (ADR-011).
  const own = user.email.toLowerCase();
  const addresses = [own, ...(await deps.store.listEmails(user.id)).filter((e) => e !== own)];
  for (const address of addresses) {
    await deps.store.linkRegistrationsByEmail(user.id, address);
    await deps.store.applyRoleInvites(user.id, address);
  }
  const profile = await deps.store.getProfile(user.id);
  if (!profile) throw new Error('account_profile_missing');
  const registrations = await deps.store.listRegistrations(user.id);
  // An account from before documents were asked for, or one whose e-mail was just confirmed.
  const documentMissing = !hasDocument(documentOf(profile));
  const pendingDocument = documentMissing ? await deps.store.getSignupDocument(user.email) : null;

  const taken = new Set(registrations.map((r) => r.eventSlug));
  const requests = await deps.store.listLinkRequests(user.id);
  const now = deps.now().getTime();
  const matches = (await deps.store.findRegistrationsByDocument(documentOf(profile))).filter(
    (m) => !m.userId && !addresses.includes(m.email) && !taken.has(m.eventSlug),
  );

  const { roles = [], ...panels } = await deps.store.listPanels(user.id);
  return {
    // Where this person may open the organisation area.
    panels,
    user: {
      email: profile.email,
      // The other addresses that are the person's (ADR-011), and what they are in each edition (#369).
      otherEmails: addresses.filter((a) => a !== own),
      // Kept on the account and never confirmed: they claim nothing until their link is used (#422).
      unconfirmedEmails: await deps.store.listUnconfirmedEmails(user.id),
      roles,
      fullName: profile.fullName,
      cpf: profile.cpf,
      passport: profile.passport,
      country: profile.country,
      institution: profile.institution,
      // Each kind of document is given once; after that only the owner changes it (#209, ADR-010).
      cpfLocked: Boolean(profile.cpf),
      passportLocked: Boolean(profile.passport),
      documentLocked: Boolean(profile.cpf || profile.passport),
      /** Nothing can be sent, and Minha área asks for it, until this is false. */
      documentMissing,
      /** What was typed when the account was asked for, to confirm or correct. */
      pendingDocument,
    },
    registrations: registrations.map((r) => {
      const state = registrationState(r);
      const open = r.payments.filter((p) => p.status === 'PENDING').at(-1);
      const paid = r.payments.find((p) => p.status === 'APPROVED');
      // A refunded registration still points at its payment: that page says what became of it (ADR-013).
      const refunded = state === 'REFUNDED' ? r.payments.find((p) => p.status === 'REFUNDED') : undefined;
      return {
        id: r.id,
        eventSlug: r.eventSlug,
        eventName: r.eventName,
        category: r.category,
        modality: r.modality,
        createdAt: r.createdAt,
        // What was typed in the form, and where it is not what the account says (#369).
        form: {
          fullName: r.fullName,
          email: r.email,
          cpf: r.cpf,
          passport: r.passport,
          country: r.country,
          institution: r.institution,
        },
        differences: differencesOf(profile, addresses, r),
        state,
        amountCents: (paid ?? open ?? refunded)?.amountCents ?? null,
        // The pay link is only useful, and only handed out, while something is owed.
        payToken: state === 'UNPAID' ? r.payToken : null,
        paymentId: (paid ?? open ?? refunded)?.id ?? null,
      };
    }),
    suggestions: matches.map((m) => {
      const request = requests.find(
        (r) =>
          r.preRegistrationId === m.id &&
          (r.status === 'NEEDS_ORGANISER' ||
            (r.status === 'PENDING' && Date.parse(r.expiresAt) > now)),
      );
      return {
        registrationId: m.id,
        eventSlug: m.eventSlug,
        eventName: m.eventName,
        maskedEmail: maskEmail(m.email),
        createdAt: m.createdAt,
        request: request?.status ?? null,
      };
    }),
  };
}

export type RegistrationDifference = 'name' | 'email' | 'document';

/**
 * Where a registration says something else than the account it belongs to. A name counts as
 * the same whatever its case and accents; a document only differs when both sides have one.
 */
function differencesOf(profile: Profile, addresses: string[], r: OwnRegistration): RegistrationDifference[] {
  const found: RegistrationDifference[] = [];
  if (normaliseName(r.fullName) !== normaliseName(profile.fullName)) found.push('name');
  if (!addresses.includes(r.email.toLowerCase())) found.push('email');
  const cpf = Boolean(profile.cpf && r.cpf && profile.cpf !== r.cpf);
  const passport = Boolean(profile.passport && r.passport && profile.passport.toUpperCase() !== r.passport.toUpperCase());
  if (cpf || passport) found.push('document');
  return found;
}

async function me(request: Request, deps: AccountDeps): Promise<Response> {
  const auth = await authenticate(request, deps);
  if ('response' in auth) return auth.response;
  return json(200, await describe(auth.user, deps));
}

export const NOTIFICATIONS_SHOWN = 50;

/** What is under the bell: the latest notices and how many are unread (#221). */
async function notifications(request: Request, deps: AccountDeps): Promise<Response> {
  const auth = await authenticate(request, deps);
  if ('response' in auth) return auth.response;
  return json(200, {
    unread: await deps.store.countUnreadNotifications(auth.user.id),
    items: await deps.store.listNotifications(auth.user.id, NOTIFICATIONS_SHOWN),
  });
}

async function notificationsRead(request: Request, deps: AccountDeps): Promise<Response> {
  const auth = await authenticate(request, deps);
  if ('response' in auth) return auth.response;
  await deps.store.markNotificationsRead(auth.user.id, deps.now());
  return json(200, { ok: true });
}

async function updateProfile(request: Request, deps: AccountDeps): Promise<Response> {
  const auth = await authenticate(request, deps);
  if ('response' in auth) return auth.response;
  const { user } = auth;
  if (!(await allowed(deps, 'profile', user.id, LIMITS.profilePerUser))) {
    return json(429, { error: 'too_many_attempts' });
  }
  const body = await readJsonObject(request);
  const profile = await deps.store.getProfile(user.id);
  if (!profile) return json(404, { error: 'profile_not_found' });

  const patch: ProfilePatch = {};
  if (body.fullName !== undefined) {
    const fullName = text(body.fullName, 150);
    if (fullName.length < 3) return json(400, { error: 'invalid_name' });
    patch.fullName = fullName;
  }
  if (body.institution !== undefined) patch.institution = text(body.institution, 200) || null;

  const document = documentPatch(profile, body);
  if ('error' in document) return json(document.status, { error: document.error });
  const refused = await writeProfile(request, deps, user, { ...patch, ...document.patch }, document.added);
  if (refused) return refused;
  return json(200, await describe(user, deps));
}

/** Too short, too long, or built on the person's own address, which is the first one anybody would try. */
export function isWeakPassword(password: string, email: string): boolean {
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) return true;
  const local = email.split('@')[0]!.toLowerCase();
  return local.length >= 4 && password.toLowerCase().includes(local);
}

/** Sets the password of the logged-in account: after confirming the e-mail, or after a recovery link. */
async function setPassword(request: Request, deps: AccountDeps): Promise<Response> {
  const auth = await authenticate(request, deps);
  if ('response' in auth) return auth.response;
  const body = await readJsonObject(request);
  const password = typeof body.password === 'string' ? body.password : '';
  if (isWeakPassword(password, auth.user.email)) return json(400, { error: 'weak_password' });
  // On the screen that follows the confirmation link the person also confirms, or corrects,
  // the document typed when the account was asked for (ADR-010, decision 4). It is written
  // first: a document that cannot be taken leaves the password as it was, to try again.
  const profile = await deps.store.getProfile(auth.user.id);
  if (profile) {
    const document = documentPatch(profile, body);
    if ('error' in document) return json(document.status, { error: document.error });
    const refused = await writeProfile(request, deps, auth.user, document.patch, document.added);
    if (refused) return refused;
  }
  await deps.auth.setPassword(auth.user.id, password);
  deps.log('account_password_set', {});
  return json(200, { ok: true });
}

// ───────────────────────────── A registration under another e-mail (#209) ─────────────────────────────

async function requestLink(request: Request, deps: AccountDeps): Promise<Response> {
  const auth = await authenticate(request, deps);
  if ('response' in auth) return auth.response;
  const { user } = auth;
  const body = await readJsonObject(request);
  const registrationId = text(body.registrationId, 40);
  const noAccess = body.noAccess === true;
  if (!(await allowed(deps, 'link', user.id, LIMITS.linkPerUser))) {
    return json(429, { error: 'too_many_attempts' });
  }

  const profile = await deps.store.getProfile(user.id);
  if (!profile) return json(404, { error: 'profile_not_found' });
  // Only a registration the account's own document points to can be asked for.
  const match = (await deps.store.findRegistrationsByDocument(documentOf(profile))).find(
    (m) => m.id === registrationId && !m.userId && m.email !== user.email,
  );
  if (!match) return json(404, { error: 'registration_not_found' });
  const own = await deps.store.listRegistrations(user.id);
  if (own.some((r) => r.eventSlug === match.eventSlug)) {
    return json(409, { error: 'already_registered' });
  }

  const token = randomBytes(32).toString('base64url');
  const now = deps.now();
  await deps.store.insertLinkRequest({
    preRegistrationId: match.id,
    userId: user.id,
    tokenHash: sha256(token),
    status: noAccess ? 'NEEDS_ORGANISER' : 'PENDING',
    expiresAt: new Date(now.getTime() + LINK_REQUEST_TTL_MS),
  });
  if (noAccess) {
    deps.log('account_link_needs_organiser', {});
    return json(202, { ok: true, request: 'NEEDS_ORGANISER' });
  }
  await send(deps, 'link', match.email, match.locale, {
    firstName: firstName(match.fullName),
    eventName: match.eventName,
    accountEmail: maskEmail(user.email),
    url: `${site(deps)}/${encodeURIComponent(match.eventSlug)}/conta/vincular?t=${encodeURIComponent(token)}`,
  });
  return json(202, { ok: true, request: 'PENDING', maskedEmail: maskEmail(match.email) });
}

/**
 * The click on the link sent to the registration's address. No login is asked:
 * holding the token is the proof that the person reads that inbox.
 */
async function confirmLink(request: Request, deps: AccountDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const token = text(body.token, 200);
  if (!token) return json(400, { error: 'invalid_token' });
  if (!(await allowed(deps, 'ip', clientIp(request), LIMITS.perIp))) {
    return json(429, { error: 'too_many_attempts' });
  }
  const linkRequest = await deps.store.findLinkRequestByTokenHash(sha256(token));
  if (!linkRequest) return json(404, { error: 'link_not_found' });
  const now = deps.now();
  if (linkRequest.status === 'CONFIRMED') return json(200, { ok: true, already: true });
  if (linkRequest.status !== 'PENDING') return json(410, { error: 'link_expired' });
  if (Date.parse(linkRequest.expiresAt) <= now.getTime()) {
    await deps.store.updateLinkRequest(linkRequest.id, 'EXPIRED', now);
    return json(410, { error: 'link_expired' });
  }
  const linked = await deps.store.linkRegistration(linkRequest.preRegistrationId, linkRequest.userId);
  if (!linked) {
    await deps.store.updateLinkRequest(linkRequest.id, 'REJECTED', now);
    return json(409, { error: 'cannot_link' });
  }
  await deps.store.updateLinkRequest(linkRequest.id, 'CONFIRMED', now);
  deps.log('account_link_confirmed', {});
  return json(200, { ok: true });
}

// ───────────────────────────── A second address, confirmed later (#422) ─────────────────────────────

/** The person asks for the link again, for an address kept on their account that was never confirmed. */
async function requestEmailConfirm(request: Request, deps: AccountDeps): Promise<Response> {
  const auth = await authenticate(request, deps);
  if ('response' in auth) return auth.response;
  const { user } = auth;
  const body = await readJsonObject(request);
  const email = text(body.email, 200).toLowerCase();
  if (!isEmail(email)) return json(400, { error: 'invalid_email' });
  if (!(await deps.store.listUnconfirmedEmails(user.id)).includes(email)) return json(404, { error: 'email_not_found' });
  if (!(await allowed(deps, 'email-confirm', `${user.id}:${email}`, LIMITS.emailConfirmPerAddress))) {
    return json(429, { error: 'too_many_attempts' });
  }
  const event = await eventFor(deps, body.eventSlug);
  if (!event) return json(404, { error: 'event_not_found' });
  const profile = await deps.store.getProfile(user.id);
  const { token, hash } = newEmailConfirmToken();
  if (!(await deps.store.setEmailConfirmToken(user.id, email, hash, deps.now()))) return json(404, { error: 'email_not_found' });
  await send(deps, 'confirmEmail', email, text(body.locale, 10), {
    firstName: profile?.fullName ? firstName(profile.fullName) : '',
    eventName: event.name,
    accountEmail: maskEmail(user.email),
    url: emailConfirmUrl(deps.siteUrl, event.slug, token),
  });
  deps.log('account_email_confirm_requested', {});
  return json(202, { ok: true });
}

/**
 * The person adds another address of theirs (#437). It is kept unconfirmed, which claims
 * nothing, and its link is sent: the address counts once the link is used.
 */
async function addEmail(request: Request, deps: AccountDeps): Promise<Response> {
  const auth = await authenticate(request, deps);
  if ('response' in auth) return auth.response;
  const { user } = auth;
  const body = await readJsonObject(request);
  const email = text(body.email, 200).toLowerCase();
  if (!isEmail(email)) return json(400, { error: 'invalid_email' });
  const holder = await deps.store.findEmailOwner(email);
  if (holder === user.id) return json(200, { ok: true, changed: false });
  // Two accounts of one person are joined by the organisers, not from here (ADR-012).
  if (holder) return json(409, { error: 'email_in_use' });
  const waiting = await deps.store.listUnconfirmedEmails(user.id);
  // Already waiting: the button next to it sends the link again.
  if (waiting.includes(email)) return json(200, { ok: true, changed: false });
  if (waiting.length >= MAX_WAITING_EMAILS) return json(409, { error: 'too_many_emails' });
  if (!(await allowed(deps, 'email-add', user.id, LIMITS.emailAddPerUser))) {
    return json(429, { error: 'too_many_attempts' });
  }
  const event = await eventFor(deps, body.eventSlug);
  if (!event) return json(404, { error: 'event_not_found' });
  const now = deps.now();
  if (!(await deps.store.addUnconfirmedEmail(user.id, email, now))) return json(200, { ok: true, changed: false });
  const profile = await deps.store.getProfile(user.id);
  const { token, hash } = newEmailConfirmToken();
  await deps.store.setEmailConfirmToken(user.id, email, hash, now);
  await send(deps, 'confirmEmail', email, text(body.locale, 10), {
    firstName: profile?.fullName ? firstName(profile.fullName) : '',
    eventName: event.name,
    accountEmail: maskEmail(user.email),
    url: emailConfirmUrl(deps.siteUrl, event.slug, token),
  });
  deps.log('account_email_added', {});
  return json(202, { ok: true, changed: true });
}

/** The person takes off an address that is still waiting for confirmation, a typo for instance. One that counts stays (ADR-011, decision 7). */
async function removeEmail(request: Request, deps: AccountDeps): Promise<Response> {
  const auth = await authenticate(request, deps);
  if ('response' in auth) return auth.response;
  const body = await readJsonObject(request);
  const email = text(body.email, 200).toLowerCase();
  if (!(await deps.store.removeUnconfirmedEmail(auth.user.id, email))) return json(404, { error: 'email_not_found' });
  deps.log('account_email_removed', {});
  return json(200, { ok: true });
}

/**
 * The click on the link sent to the address. No login is asked: holding the token is the
 * proof that the person reads that inbox.
 */
async function confirmEmail(request: Request, deps: AccountDeps): Promise<Response> {
  const body = await readJsonObject(request);
  const token = text(body.token, 200);
  if (!token) return json(400, { error: 'invalid_token' });
  if (!(await allowed(deps, 'ip', clientIp(request), LIMITS.perIp))) {
    return json(429, { error: 'too_many_attempts' });
  }
  const now = deps.now();
  const result = await deps.store.confirmEmail(emailConfirmHash(token), new Date(now.getTime() - EMAIL_CONFIRM_TTL_MS), now);
  if (!result) return json(404, { error: 'link_not_found' });
  if (result === 'expired') return json(410, { error: 'link_expired' });
  if (result === 'in_use') return json(409, { error: 'email_in_use' });
  if (result.already) return json(200, { ok: true, already: true });
  deps.log('account_email_confirmed', {});
  // The account is told at the address it logs in with.
  const [profile, event] = [await deps.store.getProfile(result.userId), await eventFor(deps, body.eventSlug)];
  if (profile && event) {
    await send(deps, 'emailConfirmed', profile.email, text(body.locale, 10), {
      firstName: firstName(profile.fullName),
      eventName: event.name,
      accountEmail: result.email,
      url: `${site(deps)}/${encodeURIComponent(event.slug)}/conta/entrar`,
    });
  }
  return json(200, { ok: true });
}

// ───────────────────────────── Registration form: document already registered (#210) ─────────────────────────────

/**
 * Tells the form that this CPF or passport already has a registration for the
 * event under another e-mail, so the person does not register twice by accident.
 */
async function checkRegistration(request: Request, deps: AccountDeps): Promise<Response> {
  if (!(await allowed(deps, 'check', clientIp(request), LIMITS.checkPerIp))) {
    return json(429, { error: 'too_many_attempts' });
  }
  const body = await readJsonObject(request);
  const event = await deps.store.findEvent(text(body.eventSlug, 40));
  if (!event) return json(404, { error: 'event_not_found' });
  const email = text(body.email, 200).toLowerCase();
  const cpf = normalizeCpf(body.cpf);
  const passport = normalizePassport(body.passport);
  const country = text(body.country, 2).toUpperCase();
  // By the CPF, by the passport with its country, or by both when both were typed (ADR-010).
  const query = {
    ...(cpf && isValidCpf(cpf) ? { cpf } : {}),
    ...(passport && country ? { passport, country } : {}),
  };
  if (Object.keys(query).length === 0) return json(200, { duplicate: false });
  const other = (await deps.store.findRegistrationsByDocument(query, event.id)).find(
    (m) => m.email !== email,
  );
  return json(200, other ? { duplicate: true, maskedEmail: maskEmail(other.email) } : { duplicate: false });
}

// ───────────────────────────── Router ─────────────────────────────

type Handler = (request: Request, deps: AccountDeps) => Promise<Response>;

const ROUTES: Record<string, Partial<Record<string, Handler>>> = {
  signup: { POST: signup },
  recover: { POST: recover },
  login: { POST: login },
  me: { GET: me },
  profile: { PUT: updateProfile },
  password: { POST: setPassword },
  'link-request': { POST: requestLink },
  'link-confirm': { POST: confirmLink },
  'email-add': { POST: addEmail },
  'email-remove': { POST: removeEmail },
  'email-confirm-request': { POST: requestEmailConfirm },
  'email-confirm': { POST: confirmEmail },
  'registration-check': { POST: checkRegistration },
  notifications: { GET: notifications },
  'notifications-read': { POST: notificationsRead },
};

/** One Vercel function serves every account action: `/api/v1/account/<action>`. */
export async function handleAccount(
  request: Request,
  action: string,
  deps: AccountDeps | null,
): Promise<Response> {
  const route = ROUTES[action];
  if (!route) return json(404, { error: 'not_found' });
  const handler = route[request.method.toUpperCase()];
  if (!handler) return json(405, { error: 'method_not_allowed' });
  if (!deps) return json(503, { error: 'accounts_unavailable' });
  try {
    return await handler(request, deps);
  } catch (error) {
    deps.log('account_request_failed', {
      action,
      error: error instanceof Error ? error.message : 'unknown',
    });
    return json(500, { error: 'server_error' });
  }
}

/**
 * The action of `/api/v1/account/<action>`. The rewrite hands it over as
 * `?action=`; when the platform passes the original address, it is the last segment.
 */
export function actionOf(request: Request, base = 'account'): string {
  const url = new URL(request.url);
  const fromQuery = url.searchParams.get('action');
  if (fromQuery) return fromQuery;
  const path = url.pathname.replace(/\/+$/, '');
  const last = decodeURIComponent(path.slice(path.lastIndexOf('/') + 1));
  return last === base ? '' : last;
}
