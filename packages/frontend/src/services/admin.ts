/**
 * Browser side of the organisation area (#219). Everything goes through
 * /api/v1/admin, where the server checks the person's role in the edition.
 */
export type PanelRole = 'ADMIN' | 'ORGANIZER';
export type MemberRole = 'ADMIN' | 'ORGANIZER' | 'REVIEWER';
export type ManualStatus = 'CONFIRMED' | 'EXEMPT' | 'CANCELLED';
export type PanelState = 'PAID' | 'PENDING' | 'UNPAID' | 'REFUNDED' | ManualStatus;

export interface PanelRegistration {
  id: string;
  fullName: string;
  email: string;
  cpf?: string | null;
  passport?: string | null;
  country?: string;
  institution: string | null;
  category: string;
  createdAt: string;
  hasAccount: boolean;
  byOrganiser: boolean;
  state: PanelState;
  payment: 'PAID' | 'PENDING' | 'UNPAID' | 'REFUNDED';
  paidCents: number | null;
  paidAt: string | null;
  /** Refunds (ADR-013), sent only where they are switched on: how it was paid, the refund that stands, and whether the viewer may start one. */
  paidWith?: PaidWith | null;
  refund?: { id: string; status: RefundStatus; route: RefundRoute } | null;
  canRefund?: boolean;
  /** Standing papers this person is an author of (#225). */
  papers?: number;
  manual: { status: ManualStatus; reason: string | null; by: string | null; at: string | null } | null;
  deleted: { at: string; by: string | null; reason: string | null } | null;
}

export interface PanelRegistrations {
  role: PanelRole;
  counts: { total: number; confirmed: number; pending: number; unpaid: number; refunded: number; cancelled: number; deleted: number };
  registrations: PanelRegistration[];
}

export interface PanelPaper {
  id: string;
  number: number;
  title: string;
  modality: string;
  areaRef: string;
  status: string;
  fileName: string;
  filePages: number | null;
  createdAt: string;
  deletedAt: string | null;
  /** `registration` is the state of that author's registration, or null when they have none (#225). */
  /** The document (ADR-010) is sent to administrators only. */
  authors: { position: number; fullName: string; email: string; cpf?: string | null; passport?: string | null; country?: string | null; registration?: PanelState | null }[];
  authorRegistered: boolean;
  /** Who reviews it (#232). */
  reviewers: { userId: string; fullName: string; email: string }[];
}

export interface PanelPapers {
  role: PanelRole;
  /** To administrators: one document under more than one address among the papers that stand (ADR-010). */
  sameDocument?: {
    cpf: string | null;
    passport: string | null;
    country: string | null;
    /** The account that holds the document, where an address can be kept (ADR-011); null without one. */
    userId?: string | null;
    /** `account`: the address the holder of the document logs in with. */
    lines: { email: string; fullName: string; papers: number[]; canKeep?: boolean; account?: boolean }[];
  }[];
  /** Set while the organisers have submissions closed by hand (#236). */
  closed?: { closedAt: string; closedBy: string } | null;
  counts: { total: number; withdrawn: number };
  submissions: PanelPaper[];
}

export interface PanelMembers {
  role: PanelRole;
  canManage: MemberRole[];
  members: { userId: string; email: string; fullName: string; role: MemberRole }[];
  invites: { email: string; role: MemberRole }[];
  /** The person looking is the owner of the site (the platform administrator). */
  owner: boolean;
  /** Every account, with its roles in the edition and whether the person looking may change it (#268). */
  accounts: {
    userId: string;
    email: string;
    /** The person's other addresses (ADR-011). */
    otherEmails?: string[];
    /** Kept on the account and never confirmed (#422). */
    unconfirmedEmails?: string[];
    fullName: string;
    institution: string | null;
    /** Sent to the owner only, who is the one who can change them (#272, ADR-010). */
    cpf?: string | null;
    passport?: string | null;
    country?: string | null;
    owner: boolean;
    roles: MemberRole[];
    canEdit: boolean;
    /** The e-mail was never confirmed: the person cannot log in yet (#398). */
    unconfirmed?: boolean;
  }[];
}

export interface PanelRequest {
  id: string;
  createdAt: string;
  registrationName: string;
  registrationEmail: string;
  accountName: string;
  accountEmail: string;
}

const KNOWN_ERRORS = [
  'refund_not_found',
  'nothing_to_refund',
  'already_refunded',
  'refund_exists',
  'route_not_allowed',
  'mercado_pago_unavailable',
  'wrong_step',
  'invalid_pix_key',
  'payment_update_failed',
  'not_logged_in',
  'not_found',
  'admin_only',
  'invalid_name',
  'invalid_email',
  'invalid_cpf',
  'invalid_passport',
  'invalid_country',
  'document_required',
  'invalid_category',
  'invalid_status',
  'reason_required',
  'registration_exists',
  'registration_not_found',
  'registration_paid',
  'invalid_role',
  'cannot_remove_self',
  'request_not_found',
  'cannot_link',
  'invalid_audience',
  'invalid_subject',
  'invalid_body',
  'no_recipients',
  'too_many_attempts',
  'not_remindable',
  'already_reminded',
  'reminders_unavailable',
  'not_a_reviewer',
  'reviewer_is_author',
  'submission_not_found',
  'reviewer_not_found',
  'owner_only',
  'account_not_found',
  'account_without_login',
  'already_confirmed',
  'email_in_use',
  'email_in_paper',
  'email_not_same_person',
  'email_not_found',
  'invalid_pair',
  'both_registered',
  'share_a_paper',
  'reviews_own_paper',
  'registration_taken',
  'not_a_second_registration',
  'registration_not_unpaid',
  'owner_account',
  'document_in_use',
  'weak_password',
] as const;

export type AdminErrorCode = (typeof KNOWN_ERRORS)[number] | 'generic';

export class AdminError extends Error {
  constructor(readonly code: AdminErrorCode) {
    super(code);
    this.name = 'AdminError';
  }
}

async function request<T>(method: 'GET' | 'POST', action: string, token: string, eventSlug: string, body?: Record<string, unknown>): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/v1/admin/${action}${method === 'GET' ? `?eventSlug=${encodeURIComponent(eventSlug)}` : ''}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify({ eventSlug, ...body }) } : {}),
    });
  } catch {
    throw new AdminError('generic');
  }
  const data = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) {
    throw new AdminError((KNOWN_ERRORS as readonly string[]).includes(data.error ?? '') ? (data.error as AdminErrorCode) : 'generic');
  }
  return data as T;
}

export const fetchPanelRegistrations = (token: string, slug: string) => request<PanelRegistrations>('GET', 'registrations', token, slug);
export const fetchPanelPapers = (token: string, slug: string) => request<PanelPapers>('GET', 'submissions', token, slug);
export const fetchPanelMembers = (token: string, slug: string) => request<PanelMembers>('GET', 'members', token, slug);
/** One side of a possible duplicate: an account, or a registration that no account has (ADR-012). */
export interface DuplicateSide {
  /** `user:<id>` or `registration:<id>`. */
  key: string;
  kind: 'user' | 'registration';
  fullName: string;
  email: string;
  otherEmails: string[];
  cpf: string | null;
  passport: string | null;
  country: string | null;
  registration: PanelState | null;
  papers: number[];
  roles: MemberRole[];
  unconfirmed: boolean;
  /** Whether this side may be the one that goes away: never the owner's account or the viewer's own. */
  canGo: boolean;
}
export interface DuplicatePair {
  reasons: ('document' | 'name' | 'email')[];
  first: DuplicateSide;
  second: DuplicateSide;
  /** Whether the viewer may join them: an administrator does not act on another administrator or on the owner. */
  canAct: boolean;
  /**
   * What fits the pair (#413): `join`; `keepEmail` when the account already has a registration and
   * the other one, unpaid, is removed as a duplicate; `manual` when that other one cannot be removed from here.
   */
  action?: 'join' | 'keepEmail' | 'manual';
}
export const fetchDuplicates = (token: string, slug: string) => request<{ pairs: DuplicatePair[] }>('GET', 'duplicates', token, slug);
export const dismissDuplicate = (token: string, slug: string, first: string, second: string) =>
  request<{ ok: true }>('POST', 'duplicate-dismiss', token, slug, { first, second });
/** Removes the unpaid second registration `gone` as a duplicate and keeps its address in the account `keep` (#413). */
export const keepDuplicateEmail = (token: string, slug: string, keep: string, gone: string) =>
  request<{ ok: true; emailKept: boolean }>('POST', 'duplicate-keep-email', token, slug, { keep, gone });
/** Joins `gone` (an account or a registration) into the account `keep`. It cannot be undone. */
export const consolidateDuplicate = (token: string, slug: string, keep: string, gone: string) =>
  request<{ ok: true }>('POST', 'duplicate-consolidate', token, slug, { keep, gone });

export const fetchPanelRequests = (token: string, slug: string) => request<{ requests: PanelRequest[] }>('GET', 'link-requests', token, slug);

export const createPanelRegistration = (token: string, slug: string, input: Record<string, unknown>) =>
  request<unknown>('POST', 'registration-create', token, slug, input);
export const setRegistrationStatus = (token: string, slug: string, id: string, status: ManualStatus | null, reason: string) =>
  request<unknown>('POST', 'registration-status', token, slug, { id, status, reason });
export const deleteRegistration = (token: string, slug: string, id: string, reason: string, confirmPaid: boolean) =>
  request<unknown>('POST', 'registration-delete', token, slug, { id, reason, confirmPaid });
export const restoreRegistration = (token: string, slug: string, id: string) =>
  request<unknown>('POST', 'registration-restore', token, slug, { id });
/** One payment reminder, sent on the spot (#225). */
export const remindRegistration = (token: string, slug: string, id: string) =>
  request<{ outcome: 'sent' | 'queued' | 'skipped' | 'failed' }>('POST', 'remind', token, slug, { id });
/** A reminder to each of these registrations that still owes the fee; the background job sends them. */
export const remindRegistrations = (token: string, slug: string, ids: string[]) =>
  request<{ queued: number; already: number }>('POST', 'remind', token, slug, { ids });
export const addMember = (token: string, slug: string, email: string, role: MemberRole) =>
  request<{ invited: boolean }>('POST', 'member-add', token, slug, { email, role });
export const removeMember = (token: string, slug: string, email: string, role: MemberRole) =>
  request<unknown>('POST', 'member-remove', token, slug, { email, role });
export const closeSubmissions = (token: string, slug: string) => request<unknown>('POST', 'submissions-close', token, slug, {});
export const reopenSubmissions = (token: string, slug: string) => request<unknown>('POST', 'submissions-reopen', token, slug, {});
export const assignReviewer = (token: string, slug: string, submissionId: string, userId: string) =>
  request<{ already?: boolean }>('POST', 'reviewer-assign', token, slug, { submissionId, userId });
export const unassignReviewer = (token: string, slug: string, submissionId: string, userId: string) =>
  request<unknown>('POST', 'reviewer-unassign', token, slug, { submissionId, userId });
export const decideRequest = (token: string, slug: string, id: string, approve: boolean) =>
  request<unknown>('POST', 'link-decide', token, slug, { id, approve });

export type Audience = 'all' | 'registered' | 'authors' | 'reviewers' | 'organisers';
export const AUDIENCES: Audience[] = ['all', 'registered', 'authors', 'reviewers', 'organisers'];

export interface SentAnnouncement {
  id: string;
  audience: Audience;
  subject: string;
  body: string;
  recipients: number;
  senderName: string;
  createdAt: string;
}

export const fetchAudiences = (token: string, slug: string) =>
  request<{ counts: Record<Audience, number> }>('GET', 'audiences', token, slug);
export const fetchAnnouncements = (token: string, slug: string) =>
  request<{ announcements: SentAnnouncement[] }>('GET', 'announcements', token, slug);
export const sendAnnouncement = (token: string, slug: string, audience: Audience, subject: string, body: string) =>
  request<{ recipients: number; sentNow: number; waiting: number }>('POST', 'announce', token, slug, { audience, subject, body });

/** A spreadsheet of what is on screen. Values that start like a formula are neutralised. */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  const cell = (value: string | number | null | undefined) => {
    let text = value === null || value === undefined ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  // The byte-order mark makes Excel read the accents right.
  return `${String.fromCharCode(0xfeff)}${rows.map((row) => row.map(cell).join(';')).join('\r\n')}`;
}

/** An administrator corrects someone's name and institution (#269). */
export const updateAccount = (
  token: string,
  slug: string,
  userId: string,
  data: { fullName: string; institution: string; email?: string; cpf?: string; passport?: string; country?: string },
) =>
  request<{ ok: true; changed: boolean }>('POST', 'account-update', token, slug, { userId, ...data });
/** Sends the person the e-mail to choose a new password (#270). */
export const sendPasswordLink = (token: string, slug: string, userId: string) =>
  request<{ ok: true; queued: boolean }>('POST', 'account-password-link', token, slug, { userId });
/** Sends the confirmation link again to someone whose e-mail is not confirmed (#398). */
export const sendConfirmLink = (token: string, slug: string, userId: string) =>
  request<{ ok: true; queued: boolean }>('POST', 'account-confirm-link', token, slug, { userId });
/** Keeps one more address in a person's list: from the notice of the papers tab (ADR-011, #377), or any address when the owner asks (#447). */
export const keepAccountEmail = (token: string, slug: string, userId: string, email: string) =>
  request<{ ok: true; changed: boolean }>('POST', 'account-email-add', token, slug, { userId, email });
/** Sends the confirmation link to an address the account kept and never confirmed (#422). */
export const sendEmailConfirmLink = (token: string, slug: string, userId: string, email: string) =>
  request<{ ok: true; queued: boolean }>('POST', 'account-email-confirm-link', token, slug, { userId, email });
/** The owner takes an address off a person's list (ADR-011). */
export const removeAccountEmail = (token: string, slug: string, userId: string, email: string) =>
  request<{ ok: true }>('POST', 'account-email-remove', token, slug, { userId, email });
/** The owner sets someone's password (#272). */
export const setAccountPassword = (token: string, slug: string, userId: string, password: string) =>
  request<{ ok: true }>('POST', 'account-password-set', token, slug, { userId, password });

// ───────────────────────────── Refunds (ADR-013) ─────────────────────────────

/** The refunds area shows only where it is switched on, like every new part (ADR-009). */
export const refundsEnabled = (): boolean => import.meta.env.VITE_REFUNDS_ENABLED === 'true';

export type PaidWith = 'card' | 'pix' | 'boleto' | 'account' | 'other';
export type RefundRoute = 'MERCADO_PAGO' | 'PIX_TRANSFER';
export type RefundStatus = 'PROCESSING' | 'FAILED' | 'AWAITING_KEY' | 'KEY_RECEIVED' | 'DONE' | 'CANCELLED';
export const PIX_KEY_TYPES = ['CPF', 'EMAIL', 'PHONE', 'RANDOM'] as const;
export type PixKeyType = (typeof PIX_KEY_TYPES)[number];

export interface PanelRefund {
  id: string;
  registrationId: string;
  fullName?: string;
  email?: string;
  paidAt?: string | null;
  paidWith?: PaidWith;
  route: RefundRoute;
  status: RefundStatus;
  amountCents: number;
  reason: string;
  createdAt: string;
  /** False when nobody asked it in the panel: it was made at Mercado Pago. */
  askedInPanel: boolean;
  requestedBy: string | null;
  /** Refusals of Mercado Pago so far. */
  attempts: number;
  /** Mercado Pago's code for the last refusal, or `no_answer`. */
  mpError: string | null;
  keyGivenAt: string | null;
  /** Null when the person gave the key on the form. */
  keyGivenBy: string | null;
  /** Sent to who can pay it only. */
  pixKey?: { type: PixKeyType; value: string } | null;
  doneAt: string | null;
  doneBy: string | null;
  doneNote: string | null;
  cancelledAt: string | null;
  cancelledBy: string | null;
  cancelReason: string | null;
}

export interface PanelRefunds {
  role: PanelRole;
  canAct: boolean;
  /** Whether Mercado Pago is set up; without it only the Pix route works. */
  mercadoPago: boolean;
  refunds: PanelRefund[];
}

/** A refund that waits for something an administrator does, not for Mercado Pago or for the person. */
export const refundNeedsAction = (refund: Pick<PanelRefund, 'status' | 'mpError'>): boolean =>
  refund.status === 'FAILED' || refund.status === 'KEY_RECEIVED' || (refund.status === 'PROCESSING' && refund.mpError === 'no_answer');

type RefundAnswer = { refund: PanelRefund };
export const fetchRefunds = (token: string, slug: string) => request<PanelRefunds>('GET', 'refunds', token, slug);
export const startRefund = (token: string, slug: string, id: string, reason: string, route: RefundRoute) =>
  request<RefundAnswer>('POST', 'refund-start', token, slug, { id, reason, route });
export const checkRefund = (token: string, slug: string, refundId: string) => request<RefundAnswer>('POST', 'refund-check', token, slug, { refundId });
export const retryRefund = (token: string, slug: string, refundId: string) => request<RefundAnswer>('POST', 'refund-retry', token, slug, { refundId });
export const switchRefundToPix = (token: string, slug: string, refundId: string) => request<RefundAnswer>('POST', 'refund-switch', token, slug, { refundId });
export const requestRefundKey = (token: string, slug: string, refundId: string) => request<RefundAnswer>('POST', 'refund-key-request', token, slug, { refundId });
export const setRefundKey = (token: string, slug: string, refundId: string, type: PixKeyType, key: string) =>
  request<RefundAnswer>('POST', 'refund-key-set', token, slug, { refundId, type, key });
export const markRefundPaid = (token: string, slug: string, refundId: string, note: string) =>
  request<RefundAnswer>('POST', 'refund-paid', token, slug, { refundId, note });
export const cancelRefund = (token: string, slug: string, refundId: string, reason: string) =>
  request<RefundAnswer>('POST', 'refund-cancel', token, slug, { refundId, reason });

// The form where the person gives the Pix key: no login, the link in the e-mail is what it takes.

export interface RefundKeyForm {
  eventName: string;
  firstName: string;
  amountCents: number;
  /** Whether a key is already there; the key itself never comes back. */
  received: boolean;
}
export type RefundKeyErrorCode = 'refund_not_found' | 'invalid_pix_key' | 'generic';
export class RefundKeyError extends Error {
  constructor(readonly code: RefundKeyErrorCode) {
    super(code);
    this.name = 'RefundKeyError';
  }
}
async function refundKey(init: RequestInit, query = ''): Promise<RefundKeyForm> {
  let response: Response;
  try {
    response = await fetch(`/api/v1/admin/refund-key${query}`, init);
  } catch {
    throw new RefundKeyError('generic');
  }
  const data = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) {
    throw new RefundKeyError(data.error === 'refund_not_found' || data.error === 'invalid_pix_key' ? data.error : 'generic');
  }
  return data as RefundKeyForm;
}
export const fetchRefundKeyForm = (token: string) => refundKey({ method: 'GET' }, `?token=${encodeURIComponent(token)}`);
export const sendRefundKey = (token: string, type: PixKeyType, key: string) =>
  refundKey({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, type, key }) });
