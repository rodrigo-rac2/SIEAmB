// Test helpers for the account handlers. Not imported by runtime code.
import type { PersonDocument } from '../core/document';
import type { Mailer, OutgoingMail } from '../payments/notifications';
import { FakeOutbox } from '../submissions/testing';
import type { AuthGateway, AuthUser, SignupStart } from './auth';
import type { AccountDeps } from './handlers';
import {
  DocumentInUseError,
  type AccountNotification,
  type AccountStore,
  type DocumentQuery,
  type EventRef,
  type LinkRequest,
  type LinkRequestStatus,
  type OwnRegistration,
  type Profile,
  type ProfilePatch,
  type RegistrationMatch,
} from './store';

export const NOW = new Date('2026-11-17T15:00:00-03:00');
export const EVENT: EventRef = { id: 'ev-2027', slug: '2027', name: 'II SIEAmB' };
export const OLD_EVENT: EventRef = { id: 'ev-2025', slug: '2025', name: 'I SIEAmB' };
/** A CPF with valid check digits, and another one. */
export const CPF = '52998224725';
export const OTHER_CPF = '11144477735';

/** A CPF with valid check digits made from any nine digits, for tests that need many different ones. */
export function cpfFrom(nine: string): string {
  const digit = (base: string): number => {
    const sum = [...base].reduce((acc, d, i) => acc + Number(d) * (base.length + 1 - i), 0);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  const first = digit(nine);
  return `${nine}${first}${digit(`${nine}${first}`)}`;
}

export interface FakeRegistration extends RegistrationMatch {
  cpf: string | null;
  passport: string | null;
  country: string;
  payments: OwnRegistration['payments'];
  manualStatus?: OwnRegistration['manualStatus'];
  institution?: string | null;
}

let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

/** In-memory AccountStore that enforces the same uniqueness rules as the database. */
export class FakeAccountStore implements AccountStore {
  events: EventRef[] = [EVENT, OLD_EVENT];
  profiles = new Map<string, Profile>();
  registrations: FakeRegistration[] = [];
  links: (LinkRequest & { tokenHash: string })[] = [];
  hits = new Map<string, number>();
  /** What waits for a confirmed e-mail, by address. */
  signupDocuments = new Map<string, PersonDocument>();

  addProfile(user: AuthUser, fullName = 'Maria Clara de Souza'): Profile {
    const profile: Profile = {
      id: user.id,
      email: user.email,
      fullName,
      cpf: null,
      passport: null,
      country: 'BR',
      institution: null,
    };
    this.profiles.set(user.id, profile);
    return profile;
  }

  addRegistration(over: Partial<FakeRegistration> = {}): FakeRegistration {
    const registration: FakeRegistration = {
      id: nextId('reg'),
      eventId: EVENT.id,
      eventSlug: EVENT.slug,
      eventName: EVENT.name,
      email: 'pessoa@ufcg.edu.br',
      fullName: 'Maria Clara de Souza',
      locale: 'pt-BR',
      createdAt: '2026-11-10T12:00:00.000Z',
      userId: null,
      cpf: null,
      passport: null,
      country: 'BR',
      payments: [],
      ...over,
    };
    this.registrations.push(registration);
    return registration;
  }

  async findEvent(slug: string) {
    return this.events.find((e) => e.slug === slug) ?? null;
  }
  async currentEvent() {
    return this.events[0] ?? null;
  }
  async getProfile(userId: string) {
    const profile = this.profiles.get(userId);
    return profile ? { ...profile } : null;
  }
  async updateProfile(userId: string, patch: ProfilePatch) {
    const profile = this.profiles.get(userId);
    if (!profile) throw new Error('profile_not_found');
    const others = [...this.profiles.values()].filter((p) => p.id !== userId);
    // One account per CPF, and one per passport with its country, as in the database.
    if (patch.cpf && others.some((p) => p.cpf === patch.cpf)) throw new DocumentInUseError();
    if (patch.passport && others.some((p) => p.passport === patch.passport && p.country === (patch.country ?? profile.country))) {
      throw new DocumentInUseError();
    }
    Object.assign(profile, patch);
    return { ...profile };
  }
  async findAccountsByDocument(document: PersonDocument) {
    if (!document.cpf && !document.passport) return [];
    return [...this.profiles.values()]
      .filter(
        (p) =>
          (document.cpf && p.cpf === document.cpf) ||
          (document.passport && p.passport === document.passport && p.country === document.country),
      )
      .map(({ id, email, cpf, passport, country }) => ({ id, email, cpf, passport, country }));
  }
  async saveSignupDocument(email: string, document: PersonDocument) {
    this.signupDocuments.set(email.toLowerCase(), { ...document });
  }
  async getSignupDocument(email: string) {
    const waiting = this.signupDocuments.get(email.toLowerCase());
    return waiting ? { ...waiting } : null;
  }
  async deleteSignupDocument(email: string) {
    this.signupDocuments.delete(email.toLowerCase());
  }
  async linkRegistrationsByEmail(userId: string, email: string) {
    let linked = 0;
    for (const r of this.registrations.filter((x) => x.email === email && !x.userId)) {
      if (await this.linkRegistration(r.id, userId)) linked += 1;
    }
    return linked;
  }
  /** Other addresses that count, by account id (ADR-011). */
  otherEmails = new Map<string, string[]>();
  async listEmails(userId: string) {
    const primary = this.profiles.get(userId)?.email;
    return [...(primary ? [primary] : []), ...(this.otherEmails.get(userId) ?? [])];
  }
  async findSecondaryEmailOwner(email: string) {
    return [...this.otherEmails].find(([, list]) => list.includes(email.toLowerCase()))?.[0] ?? null;
  }
  /** Addresses nobody confirmed, by account id, with the link that was last sent for each (#422). */
  unconfirmedEmails = new Map<string, { email: string; tokenHash?: string; sentAt?: Date; confirmedAt?: Date }[]>();
  /** Addresses someone else took in the meantime: confirming one is refused. */
  takenEmails = new Set<string>();
  async listUnconfirmedEmails(userId: string) {
    return (this.unconfirmedEmails.get(userId) ?? []).filter((e) => !e.confirmedAt).map((e) => e.email);
  }
  async findEmailOwner(email: string) {
    const address = email.toLowerCase();
    for (const [id, profile] of this.profiles) if (profile.email.toLowerCase() === address) return id;
    if (this.takenEmails.has(address)) return 'someone-else';
    return this.findSecondaryEmailOwner(address);
  }
  async addUnconfirmedEmail(userId: string, email: string) {
    const lines = this.unconfirmedEmails.get(userId) ?? [];
    if (lines.some((e) => e.email === email.toLowerCase())) return false;
    this.unconfirmedEmails.set(userId, [...lines, { email: email.toLowerCase() }]);
    return true;
  }
  async removeUnconfirmedEmail(userId: string, email: string) {
    const lines = this.unconfirmedEmails.get(userId) ?? [];
    const kept = lines.filter((e) => e.confirmedAt || e.email !== email.toLowerCase());
    this.unconfirmedEmails.set(userId, kept);
    return kept.length < lines.length;
  }
  async setEmailConfirmToken(userId: string, email: string, tokenHash: string, now: Date) {
    const line = (this.unconfirmedEmails.get(userId) ?? []).find((e) => e.email === email.toLowerCase() && !e.confirmedAt);
    if (!line) return false;
    line.tokenHash = tokenHash;
    line.sentAt = now;
    return true;
  }
  async confirmEmail(tokenHash: string, sentAfter: Date, now: Date) {
    for (const [userId, lines] of this.unconfirmedEmails) {
      const line = lines.find((e) => e.tokenHash === tokenHash);
      if (!line) continue;
      if (line.confirmedAt) return { userId, email: line.email, already: true };
      if (!line.sentAt || line.sentAt.getTime() < sentAfter.getTime()) return 'expired' as const;
      if (this.takenEmails.has(line.email)) return 'in_use' as const;
      line.confirmedAt = now;
      this.otherEmails.set(userId, [...(this.otherEmails.get(userId) ?? []), line.email]);
      return { userId, email: line.email, already: false };
    }
    return null;
  }
  async listRegistrations(userId: string): Promise<OwnRegistration[]> {
    return this.registrations
      .filter((r) => r.userId === userId)
      .map((r) => ({
        id: r.id,
        eventSlug: r.eventSlug,
        eventName: r.eventName,
        category: 'ESTUDANTE_POS',
        modality: 'ONLINE',
        createdAt: r.createdAt,
        fullName: r.fullName,
        email: r.email,
        cpf: r.cpf,
        passport: r.passport,
        country: r.country,
        institution: r.institution ?? null,
        payToken: `pay-${r.id}`,
        manualStatus: r.manualStatus ?? null,
        payments: r.payments,
      }));
  }
  async findRegistrationsByDocument(query: DocumentQuery, eventId?: string) {
    if (!query.cpf && !(query.passport && query.country)) return [];
    return this.registrations.filter(
      (r) =>
        (!eventId || r.eventId === eventId) &&
        ((query.cpf && r.cpf === query.cpf) ||
          (query.passport && r.passport === query.passport && (r.country === query.country || r.country === 'BR'))),
    );
  }
  async findRegistration(id: string) {
    return this.registrations.find((r) => r.id === id) ?? null;
  }
  async linkRegistration(preRegistrationId: string, userId: string) {
    const registration = this.registrations.find((r) => r.id === preRegistrationId);
    if (!registration || registration.userId) return false;
    if (this.registrations.some((r) => r.userId === userId && r.eventId === registration.eventId)) {
      return false;
    }
    registration.userId = userId;
    return true;
  }
  async insertLinkRequest(request: {
    preRegistrationId: string;
    userId: string;
    tokenHash: string;
    status: LinkRequestStatus;
    expiresAt: Date;
  }) {
    const row = {
      id: nextId('link'),
      preRegistrationId: request.preRegistrationId,
      userId: request.userId,
      tokenHash: request.tokenHash,
      status: request.status,
      expiresAt: request.expiresAt.toISOString(),
    };
    this.links.push(row);
    return row;
  }
  async findLinkRequestByTokenHash(tokenHash: string) {
    return this.links.find((l) => l.tokenHash === tokenHash) ?? null;
  }
  async listLinkRequests(userId: string) {
    return this.links.filter((l) => l.userId === userId);
  }
  async updateLinkRequest(id: string, status: LinkRequestStatus) {
    const link = this.links.find((l) => l.id === id);
    if (link) link.status = status;
  }
  notices: (AccountNotification & { userId: string })[] = [];
  async listNotifications(userId: string, limit: number) {
    return this.notices
      .filter((n) => n.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map(({ userId: _owner, ...n }) => n);
  }
  async countUnreadNotifications(userId: string) {
    return this.notices.filter((n) => n.userId === userId && !n.readAt).length;
  }
  async markNotificationsRead(userId: string, now: Date) {
    for (const n of this.notices) if (n.userId === userId && !n.readAt) n.readAt = now.toISOString();
  }
  invitesApplied: string[] = [];
  panels: { platformAdmin: boolean; slugs: string[]; reviewing: string[]; roles?: { eventSlug: string; role: string }[] } = {
    platformAdmin: false,
    slugs: [],
    reviewing: [],
  };
  async applyRoleInvites(_userId: string, email: string) {
    this.invitesApplied.push(email);
  }
  async listPanels() {
    return this.panels;
  }
  async hitRateLimit(key: string, _windowSeconds: number, max: number) {
    const count = (this.hits.get(key) ?? 0) + 1;
    this.hits.set(key, count);
    return count <= max;
  }
}

/** The login service, in memory: accounts, their tokens, and what was asked of it. */
export class FakeAuth implements AuthGateway {
  /** email → confirmed? */
  accounts = new Map<string, boolean>();
  tokens = new Map<string, AuthUser>();
  passwords: { userId: string; password: string }[] = [];
  signups: string[] = [];
  fail = false;

  login(user: AuthUser, token = `token-${user.id}`): string {
    this.tokens.set(token, user);
    return token;
  }
  async startSignup(email: string): Promise<SignupStart> {
    if (this.fail) throw new Error('auth_signup_failed: 500');
    this.signups.push(email);
    if (this.accounts.get(email)) return { kind: 'exists' };
    this.accounts.set(email, false);
    return { kind: 'link', tokenHash: `hash-for-${email}` };
  }
  async startRecovery(email: string) {
    if (this.fail) throw new Error('auth_recovery_failed: 500');
    return this.accounts.has(email) ? { tokenHash: `recovery-for-${email}` } : null;
  }
  /** email → the password that logs in, for accounts that are confirmed. */
  logins = new Map<string, string>();
  signIns: string[] = [];
  async signIn(email: string, password: string) {
    if (this.fail) throw new Error('auth_sign_in_failed: 500');
    this.signIns.push(email);
    return this.logins.get(email) === password ? { accessToken: `access-${email}`, refreshToken: `refresh-${email}` } : null;
  }
  async userFromToken(accessToken: string) {
    return this.tokens.get(accessToken) ?? null;
  }
  async setPassword(userId: string, password: string) {
    this.passwords.push({ userId, password });
  }
  /** Ids of the accounts whose e-mail is not confirmed (#398). */
  unconfirmed: string[] = [];
  failList = false;
  async listUnconfirmed(): Promise<string[]> {
    if (this.failList) throw new Error('auth_list_failed: 500');
    return this.unconfirmed;
  }
  emails: { userId: string; email: string }[] = [];
  async setEmail(userId: string, email: string): Promise<'ok' | 'in_use'> {
    if (this.accounts.has(email)) return 'in_use';
    this.emails.push({ userId, email });
    return 'ok';
  }
}

export const USER: AuthUser = { id: 'user-1', email: 'maria@ufcg.edu.br', emailConfirmed: true };

export function setup(options: { failSends?: boolean; noMailer?: boolean; noOutbox?: boolean; failOutbox?: boolean } = {}) {
  const store = new FakeAccountStore();
  const auth = new FakeAuth();
  const outbox = new FakeOutbox();
  if (options.failOutbox) {
    outbox.enqueueOutbox = async () => {
      throw new Error('db down');
    };
  }
  const sent: OutgoingMail[] = [];
  const logs: { event: string; data: Record<string, unknown> }[] = [];
  /** Flip to make the mail server recover or fail in the middle of a test. */
  const smtp = { down: Boolean(options.failSends) };
  const mailer: Mailer = {
    async send(mail) {
      if (smtp.down) throw new Error('smtp down');
      sent.push(mail);
    },
  };
  const deps: AccountDeps = {
    store,
    auth,
    mailer: options.noMailer ? undefined : mailer,
    outbox: options.noOutbox ? undefined : outbox,
    siteUrl: 'https://dev.sieamb.org/',
    log: (event, data) => logs.push({ event, data }),
    now: () => NOW,
    pepper: 'test-pepper',
  };
  return { store, auth, outbox, sent, logs, smtp, mailer, deps };
}

export function call(
  method: string,
  action: string,
  options: { body?: unknown; token?: string; ip?: string } = {},
): Request {
  return new Request(`https://dev.sieamb.org/api/v1/account/${action}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      'x-forwarded-for': options.ip ?? '203.0.113.7',
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
}
