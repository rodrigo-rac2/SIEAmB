// Test helpers for refunds. Not imported by runtime code.
import { EVENT, NOW, ADMIN, PLATFORM, setup as adminSetup } from '../admin/testing';
import type { AdminRegistration } from '../admin/store';
import { paidWith, type MercadoPagoOrder, type PaidWith } from '../payments/mercadoPago';
import { FakeStore, ORDER_ID, TOKEN, mercadoPago, order } from '../payments/testing';
import type { Payment } from '../payments/store';
import type { RefundDeps } from './flow';
import {
  RefundExistsError,
  type NewRefund,
  type Refund,
  type RefundLine,
  type RefundPatch,
  type RefundPerson,
  type RefundStaff,
  type RefundStatus,
  type RefundStore,
} from './store';

export const KEY_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** In-memory RefundStore with the rules of the database: one standing refund per payment, compare-and-swap. */
export class FakeRefundStore implements RefundStore {
  rows: Refund[] = [];
  people = new Map<string, RefundPerson>();
  staff: (RefundStaff & { eventId: string | null })[] = [
    { eventId: EVENT.id, userId: ADMIN.id, email: ADMIN.email, fullName: 'Najara Escarião' },
    // An owner of the site: counts in every edition.
    { eventId: null, userId: PLATFORM.id, email: PLATFORM.email, fullName: 'Rodrigo Dono' },
  ];
  failNextPatch = false;
  private sequence = 0;

  constructor(private readonly payments: FakeStore) {}

  async insertRefund(input: NewRefund, now: Date): Promise<Refund> {
    if (this.rows.some((r) => r.paymentId === input.paymentId && r.status !== 'CANCELLED')) throw new RefundExistsError();
    this.sequence += 1;
    const refund: Refund = {
      id: `dddddddd-0000-4000-8000-${String(this.sequence).padStart(12, '0')}`,
      eventId: input.eventId,
      preRegistrationId: input.preRegistrationId,
      paymentId: input.paymentId,
      route: input.route,
      status: input.status,
      amountCents: input.amountCents,
      reason: input.reason,
      requestedBy: input.requestedBy,
      attempts: 0,
      mpRefundId: null,
      mpError: null,
      keyToken: input.keyToken ?? null,
      pixKey: null,
      keyGivenAt: null,
      keyGivenBy: null,
      doneAt: input.doneAt ?? null,
      doneBy: null,
      doneNote: null,
      cancelledAt: null,
      cancelledBy: null,
      cancelReason: null,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    this.rows.push(refund);
    return { ...refund };
  }
  private copy = (refund: Refund | undefined) => (refund ? { ...refund } : null);
  async findRefund(id: string) {
    return this.copy(this.rows.find((r) => r.id === id));
  }
  async findRefundByKeyToken(token: string) {
    return this.copy(this.rows.find((r) => r.keyToken === token));
  }
  async findStandingRefund(paymentId: string) {
    return this.copy(this.rows.find((r) => r.paymentId === paymentId && r.status !== 'CANCELLED'));
  }
  async listRefunds(eventId: string): Promise<RefundLine[]> {
    return this.rows
      .filter((r) => r.eventId === eventId)
      .map((r) => {
        const person = this.people.get(r.preRegistrationId);
        const payment = this.payments.payments.find((p) => p.id === r.paymentId);
        return { ...r, fullName: person?.fullName ?? '', email: person?.email ?? '', paidAt: payment?.paidAt ?? null, paidWith: this.how(r.paymentId) };
      })
      .reverse();
  }
  async listProcessing(updatedBefore: Date, limit: number) {
    return this.rows
      .filter((r) => r.status === 'PROCESSING' && r.route === 'MERCADO_PAGO' && new Date(r.updatedAt) < updatedBefore)
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }
  async patchRefund(id: string, from: RefundStatus[], patch: RefundPatch, now: Date) {
    if (this.failNextPatch) {
      this.failNextPatch = false;
      throw new Error('refunds_store_failed: 500');
    }
    const refund = this.rows.find((r) => r.id === id);
    if (!refund || !from.includes(refund.status)) return null;
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) (refund as unknown as Record<string, unknown>)[key] = value;
    }
    refund.updatedAt = now.toISOString();
    return { ...refund };
  }
  async eraseLeftoverKeys(now: Date) {
    const left = this.rows.filter((r) => (r.status === 'DONE' || r.status === 'CANCELLED') && (r.pixKey !== null || r.keyToken !== null));
    for (const refund of left) Object.assign(refund, { pixKey: null, keyToken: null, updatedAt: now.toISOString() });
    return left.length;
  }
  async findPerson(registrationId: string) {
    const person = this.people.get(registrationId);
    return person ? { ...person } : null;
  }
  private how(paymentId: string): PaidWith {
    const snapshot = this.payments.snapshots.get(paymentId) as { payments?: { type?: string | null }[] } | undefined;
    return paidWith(snapshot?.payments?.[0]?.type);
  }
  async paidWithOf(paymentId: string) {
    return this.how(paymentId);
  }
  async listStaff(eventId: string) {
    return this.staff.filter((s) => s.eventId === eventId || s.eventId === null).map(({ eventId: _e, ...rest }) => rest);
  }
}

/** Mercado Pago's payment type for each way of paying. */
const TYPE: Record<PaidWith, string> = { card: 'credit_card', pix: 'bank_transfer', boleto: 'ticket', account: 'account_money', other: 'crypto_transfer' };

/** The order as Mercado Pago shows it after the whole amount went back. */
export const refundedOrder = (how: PaidWith = 'card', overrides: Partial<MercadoPagoOrder> = {}): MercadoPagoOrder =>
  order({
    status: 'refunded',
    status_detail: 'refunded',
    transactions: {
      payments: [{ id: 'PAY01', status: 'refunded', status_detail: 'refunded', amount: '50.00', paid_amount: '50.00', payment_method: { id: 'x', type: TYPE[how] } }],
      refunds: [{ id: 'REF01', transaction_id: 'PAY01', amount: '50.00', status: 'processed' }],
    },
    ...overrides,
  });

/** What Mercado Pago answers when it refuses: `{ errors: [{ code }] }`. */
export const refusal = (code: string, status = 400) => new Response(JSON.stringify({ errors: [{ code, message: 'x' }] }), { status });

/**
 * The panel with refunds switched on: the organisation area's fixtures plus payments,
 * refunds and a Mercado Pago double. `paid()` gives a registration with an approved payment.
 */
export function setup(options: { mercadoPago?: (Response | Error)[]; accessToken?: string | null } = {}) {
  const base = adminSetup();
  const payments = new FakeStore();
  payments.clock = NOW;
  const refunds = new FakeRefundStore(payments);
  const fetchMock = mercadoPago(...(options.mercadoPago ?? []));
  const clock = { now: NOW };
  const refundDeps: RefundDeps = {
    refunds,
    payments,
    outbox: base.outbox,
    mailer: base.deps.mailer,
    siteUrl: 'https://dev.sieamb.org/',
    accessToken: options.accessToken === null ? undefined : (options.accessToken ?? TOKEN),
    fetch: fetchMock as unknown as typeof fetch,
    now: () => clock.now,
    log: base.deps.log,
  };
  base.deps.refunds = refundDeps;

  const paid = (
    how: PaidWith = 'card',
    over: Partial<AdminRegistration> & { locale?: string; payment?: Partial<Payment> } = {},
  ): { registration: AdminRegistration; payment: Payment } => {
    const { locale, payment: paymentOver, ...registrationOver } = over;
    const registration = base.store.seed({ fullName: 'Maria Clara de Souza', email: 'maria@ufcg.edu.br', ...registrationOver });
    const payment = payments.seed({
      eventId: EVENT.id,
      preRegistrationId: registration.id,
      status: 'APPROVED',
      mpOrderId: ORDER_ID,
      mpStatus: 'processed',
      mpStatusDetail: 'accredited',
      paidAt: '2026-11-20T12:00:00.000Z',
      ...paymentOver,
    });
    payments.snapshots.set(payment.id, { payments: [{ type: TYPE[how] }] });
    // The panel reads payments from its own store: keep both in step, as the database does.
    Object.defineProperty(registration, 'payments', {
      get: () => payments.payments.filter((p) => p.preRegistrationId === registration.id).map((p) => ({ status: p.status, amountCents: p.amountCents, paidAt: p.paidAt, paidWith: paidWith(TYPE[how]) })),
      enumerable: true,
      configurable: true,
    });
    refunds.people.set(registration.id, {
      registrationId: registration.id,
      eventId: EVENT.id,
      eventSlug: EVENT.slug,
      eventName: EVENT.name,
      fullName: registration.fullName,
      email: registration.email,
      locale: locale ?? 'pt-BR',
      userId: registration.userId,
    });
    return { registration, payment: { ...payment } };
  };

  /** The e-mails recorded so far, as `to | subject`. */
  const mails = () => base.outbox.rows.map((r) => `${r.to} | ${r.subject}`);
  const notices = () => base.outbox.notifications.map((n) => `${n.userId} | ${n.kind}`);
  return { ...base, payments, refunds, refundDeps, fetchMock, clock, paid, mails, notices };
}
