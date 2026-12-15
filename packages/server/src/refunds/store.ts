import type { PaidWith } from '../payments/mercadoPago';

/** How the money goes back (ADR-013). */
export type RefundRoute = 'MERCADO_PAGO' | 'PIX_TRANSFER';

/**
 * Where a refund stands.
 * - PROCESSING: asked of Mercado Pago, not confirmed yet
 * - FAILED: Mercado Pago refused; an administrator tries again, changes the route or gives up
 * - AWAITING_KEY: the person was asked for a Pix key
 * - KEY_RECEIVED: the key is here; an administrator pays by Pix and marks it
 * - DONE: the money went back
 * - CANCELLED: given up before any money moved
 */
export type RefundStatus = 'PROCESSING' | 'FAILED' | 'AWAITING_KEY' | 'KEY_RECEIVED' | 'DONE' | 'CANCELLED';

export const OPEN_REFUND: RefundStatus[] = ['PROCESSING', 'FAILED', 'AWAITING_KEY', 'KEY_RECEIVED'];

export interface Refund {
  id: string;
  eventId: string;
  preRegistrationId: string;
  paymentId: string;
  route: RefundRoute;
  status: RefundStatus;
  amountCents: number;
  reason: string;
  /** Null when nobody asked it in the panel: the refund was seen at Mercado Pago. */
  requestedBy: string | null;
  /** Refusals of Mercado Pago so far. */
  attempts: number;
  mpRefundId: string | null;
  /** A code of Mercado Pago, or `no_answer`. Never personal data. */
  mpError: string | null;
  keyToken: string | null;
  /** `<TYPE>:<value>`. Personal data: never logged, erased when the refund is paid or cancelled. */
  pixKey: string | null;
  keyGivenAt: string | null;
  /** Null when the person gave the key on the form. */
  keyGivenBy: string | null;
  doneAt: string | null;
  /** Null when Mercado Pago confirmed it. */
  doneBy: string | null;
  doneNote: string | null;
  cancelledAt: string | null;
  cancelledBy: string | null;
  cancelReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NewRefund {
  eventId: string;
  preRegistrationId: string;
  paymentId: string;
  route: RefundRoute;
  status: RefundStatus;
  amountCents: number;
  reason: string;
  requestedBy: string | null;
  keyToken?: string | null;
  doneAt?: string | null;
}

export type RefundPatch = Partial<
  Pick<
    Refund,
    | 'route'
    | 'status'
    | 'attempts'
    | 'mpRefundId'
    | 'mpError'
    | 'keyToken'
    | 'pixKey'
    | 'keyGivenAt'
    | 'keyGivenBy'
    | 'doneAt'
    | 'doneBy'
    | 'doneNote'
    | 'cancelledAt'
    | 'cancelledBy'
    | 'cancelReason'
  >
>;

/** A refund as the panel lists it: with whose it is and how the payment was made. */
export interface RefundLine extends Refund {
  fullName: string;
  email: string;
  paidAt: string | null;
  paidWith: PaidWith;
}

/** Who a refund is about, and how to write to them. Personal data: never log it. */
export interface RefundPerson {
  registrationId: string;
  eventId: string;
  eventSlug: string;
  eventName: string;
  fullName: string;
  email: string;
  locale: string;
  /** The account the registration belongs to, when it has one: it also gets the notice in the site. */
  userId: string | null;
}

/** Someone who can act on a refund: an Administrador of the edition or an owner of the site. */
export interface RefundStaff {
  userId: string;
  email: string;
  fullName: string;
}

/** The payment already has a refund that stands. */
export class RefundExistsError extends Error {
  constructor() {
    super('refund_exists');
    this.name = 'RefundExistsError';
  }
}

export interface RefundStore {
  /** Throws RefundExistsError when the payment already has a refund that was not cancelled. */
  insertRefund(input: NewRefund, now: Date): Promise<Refund>;
  findRefund(id: string): Promise<Refund | null>;
  findRefundByKeyToken(token: string): Promise<Refund | null>;
  /** The refund of a payment that was not cancelled, if any. */
  findStandingRefund(paymentId: string): Promise<Refund | null>;
  listRefunds(eventId: string): Promise<RefundLine[]>;
  /** Refunds asked of Mercado Pago and not confirmed, not looked at since `updatedBefore`, stalest first. */
  listProcessing(updatedBefore: Date, limit: number): Promise<Refund[]>;
  /**
   * Changes a refund only while it is in one of the `from` statuses, in one step. Null when
   * it no longer was: someone else moved it first, and nothing was written.
   */
  patchRefund(id: string, from: RefundStatus[], patch: RefundPatch, now: Date): Promise<Refund | null>;
  /** Erases Pix keys left on refunds that are over; how many rows. A safety net for a write that failed. */
  eraseLeftoverKeys(now: Date): Promise<number>;
  findPerson(registrationId: string): Promise<RefundPerson | null>;
  /** How a payment was made, from the last order read from Mercado Pago. */
  paidWithOf(paymentId: string): Promise<PaidWith>;
  listStaff(eventId: string): Promise<RefundStaff[]>;
}
