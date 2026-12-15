import { RestError, UNIQUE_VIOLATION, q, type RestClient } from '../core/rest';
import { paidWith, type PaidWith } from '../payments/mercadoPago';
import {
  RefundExistsError,
  type NewRefund,
  type Refund,
  type RefundLine,
  type RefundPatch,
  type RefundPerson,
  type RefundRoute,
  type RefundStaff,
  type RefundStatus,
  type RefundStore,
} from './store';

interface RefundRow {
  id: string;
  event_id: string;
  pre_registration_id: string;
  payment_id: string;
  route: RefundRoute;
  status: RefundStatus;
  amount_cents: number;
  reason: string;
  requested_by: string | null;
  attempts: number;
  mp_refund_id: string | null;
  mp_error: string | null;
  key_token: string | null;
  pix_key: string | null;
  key_given_at: string | null;
  key_given_by: string | null;
  done_at: string | null;
  done_by: string | null;
  done_note: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
  created_at: string;
  updated_at: string;
}

const COLUMNS =
  'id,event_id,pre_registration_id,payment_id,route,status,amount_cents,reason,requested_by,attempts,mp_refund_id,mp_error,key_token,pix_key,key_given_at,key_given_by,done_at,done_by,done_note,cancelled_at,cancelled_by,cancel_reason,created_at,updated_at';

const toRefund = (row: RefundRow): Refund => ({
  id: row.id,
  eventId: row.event_id,
  preRegistrationId: row.pre_registration_id,
  paymentId: row.payment_id,
  route: row.route,
  status: row.status,
  amountCents: row.amount_cents,
  reason: row.reason,
  requestedBy: row.requested_by,
  attempts: row.attempts,
  mpRefundId: row.mp_refund_id,
  mpError: row.mp_error,
  keyToken: row.key_token,
  pixKey: row.pix_key,
  keyGivenAt: row.key_given_at,
  keyGivenBy: row.key_given_by,
  doneAt: row.done_at,
  doneBy: row.done_by,
  doneNote: row.done_note,
  cancelledAt: row.cancelled_at,
  cancelledBy: row.cancelled_by,
  cancelReason: row.cancel_reason,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const PATCH: Record<keyof RefundPatch, string> = {
  route: 'route',
  status: 'status',
  attempts: 'attempts',
  mpRefundId: 'mp_refund_id',
  mpError: 'mp_error',
  keyToken: 'key_token',
  pixKey: 'pix_key',
  keyGivenAt: 'key_given_at',
  keyGivenBy: 'key_given_by',
  doneAt: 'done_at',
  doneBy: 'done_by',
  doneNote: 'done_note',
  cancelledAt: 'cancelled_at',
  cancelledBy: 'cancelled_by',
  cancelReason: 'cancel_reason',
};

/** The payment type Mercado Pago gave for the first payment of the order, as kept in the snapshot. */
const SNAPSHOT_TYPE = 'paid_type:order_snapshot->payments->0->>type';

/** Refunds in Supabase, through the REST API with the service role key. Server only. */
export class SupabaseRefundStore implements RefundStore {
  constructor(private readonly rest: RestClient) {}

  async insertRefund(input: NewRefund, now: Date): Promise<Refund> {
    try {
      const rows = await this.rest.request<RefundRow[]>(`refunds?select=${COLUMNS}`, {
        method: 'POST',
        body: JSON.stringify({
          event_id: input.eventId,
          pre_registration_id: input.preRegistrationId,
          payment_id: input.paymentId,
          route: input.route,
          status: input.status,
          amount_cents: input.amountCents,
          reason: input.reason,
          requested_by: input.requestedBy,
          key_token: input.keyToken ?? null,
          done_at: input.doneAt ?? null,
          created_at: now.toISOString(),
          updated_at: now.toISOString(),
        }),
      });
      if (!rows[0]) throw new Error('refunds_store_failed: insert returned no row');
      return toRefund(rows[0]);
    } catch (error) {
      if (error instanceof RestError && error.code === UNIQUE_VIOLATION) throw new RefundExistsError();
      throw error;
    }
  }

  private async one(filter: string): Promise<Refund | null> {
    const rows = await this.rest.request<RefundRow[]>(`refunds?${filter}&select=${COLUMNS}&limit=1`);
    return rows[0] ? toRefund(rows[0]) : null;
  }

  findRefund(id: string): Promise<Refund | null> {
    return this.one(`id=eq.${q(id)}`);
  }

  findRefundByKeyToken(token: string): Promise<Refund | null> {
    return this.one(`key_token=eq.${q(token)}`);
  }

  findStandingRefund(paymentId: string): Promise<Refund | null> {
    return this.one(`payment_id=eq.${q(paymentId)}&status=neq.CANCELLED`);
  }

  async listRefunds(eventId: string): Promise<RefundLine[]> {
    const rows = await this.rest.request<
      (RefundRow & {
        pre_registration: { full_name: string; email: string } | null;
        payment: { paid_at: string | null; paid_type: string | null } | null;
      })[]
    >(
      `refunds?event_id=eq.${q(eventId)}&select=${COLUMNS},pre_registration:pre_registrations(full_name,email),payment:payments(paid_at,${SNAPSHOT_TYPE})&order=created_at.desc`,
    );
    return rows.map((row) => ({
      ...toRefund(row),
      fullName: row.pre_registration?.full_name ?? '',
      email: row.pre_registration?.email ?? '',
      paidAt: row.payment?.paid_at ?? null,
      paidWith: paidWith(row.payment?.paid_type),
    }));
  }

  async listProcessing(updatedBefore: Date, limit: number): Promise<Refund[]> {
    const rows = await this.rest.request<RefundRow[]>(
      `refunds?status=eq.PROCESSING&route=eq.MERCADO_PAGO&updated_at=lt.${q(updatedBefore.toISOString())}&select=${COLUMNS}&order=updated_at.asc&limit=${limit}`,
    );
    return rows.map(toRefund);
  }

  async patchRefund(id: string, from: RefundStatus[], patch: RefundPatch, now: Date): Promise<Refund | null> {
    const body: Record<string, unknown> = { updated_at: now.toISOString() };
    for (const [key, value] of Object.entries(patch) as [keyof RefundPatch, unknown][]) {
      if (value !== undefined) body[PATCH[key]] = value;
    }
    // The status filter makes it a compare-and-swap: no row comes back when someone moved it first.
    const rows = await this.rest.request<RefundRow[]>(
      `refunds?id=eq.${q(id)}&status=in.(${from.join(',')})&select=${COLUMNS}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    );
    return rows[0] ? toRefund(rows[0]) : null;
  }

  async eraseLeftoverKeys(now: Date): Promise<number> {
    const rows = await this.rest.request<{ id: string }[]>(
      'refunds?status=in.(DONE,CANCELLED)&or=(pix_key.not.is.null,key_token.not.is.null)&select=id',
      { method: 'PATCH', body: JSON.stringify({ pix_key: null, key_token: null, updated_at: now.toISOString() }) },
    );
    return rows.length;
  }

  async findPerson(registrationId: string): Promise<RefundPerson | null> {
    const rows = await this.rest.request<
      {
        id: string;
        full_name: string;
        email: string;
        locale: string;
        user_id: string | null;
        event: { id: string; slug: string; name: string } | null;
      }[]
    >(
      `pre_registrations?id=eq.${q(registrationId)}&select=id,full_name,email,locale,user_id,event:events(id,slug,name)&limit=1`,
    );
    const row = rows[0];
    if (!row?.event) return null;
    return {
      registrationId: row.id,
      eventId: row.event.id,
      eventSlug: row.event.slug,
      eventName: row.event.name,
      fullName: row.full_name,
      email: row.email,
      locale: row.locale,
      userId: row.user_id,
    };
  }

  async paidWithOf(paymentId: string): Promise<PaidWith> {
    const rows = await this.rest.request<{ paid_type: string | null }[]>(
      `payments?id=eq.${q(paymentId)}&select=${SNAPSHOT_TYPE}&limit=1`,
    );
    return paidWith(rows[0]?.paid_type);
  }

  async listStaff(eventId: string): Promise<RefundStaff[]> {
    type UserRow = { id: string; email: string; full_name: string };
    const [members, owners] = await Promise.all([
      this.rest.request<{ user: UserRow | null }[]>(
        `event_members?event_id=eq.${q(eventId)}&role=eq.ADMIN&select=user:users(id,email,full_name)&order=created_at.asc`,
      ),
      this.rest.request<UserRow[]>('users?is_platform_admin=is.true&select=id,email,full_name&order=created_at.asc'),
    ]);
    const all = [...members.flatMap((m) => (m.user ? [m.user] : [])), ...owners];
    return [...new Map(all.map((u) => [u.id, { userId: u.id, email: u.email, fullName: u.full_name }])).values()];
  }
}
