import { describe, expect, it, vi } from 'vitest';
import { RestClient } from '../core/rest';
import { RefundExistsError } from './store';
import { SupabaseRefundStore } from './supabaseStore';

const NOW = new Date('2026-12-15T15:00:00.000Z');
const ROW = {
  id: 'dddddddd-0000-4000-8000-000000000001',
  event_id: 'bbbbbbbb-0000-4000-8000-000000000001',
  pre_registration_id: 'aaaaaaaa-0000-4000-8000-000000000001',
  payment_id: 'cccccccc-0000-4000-8000-000000000001',
  route: 'PIX_TRANSFER',
  status: 'KEY_RECEIVED',
  amount_cents: 7000,
  reason: 'não poderá participar',
  requested_by: 'user-admin',
  attempts: 1,
  mp_refund_id: null,
  mp_error: 'cannot_refund_order',
  key_token: '11111111-1111-4111-8111-111111111111',
  pix_key: 'CPF:52998224725',
  key_given_at: '2026-12-15T14:00:00.000Z',
  key_given_by: null,
  done_at: null,
  done_by: null,
  done_note: null,
  cancelled_at: null,
  cancelled_by: null,
  cancel_reason: null,
  created_at: '2026-12-15T13:00:00.000Z',
  updated_at: '2026-12-15T14:00:00.000Z',
};
const COLUMNS =
  'id,event_id,pre_registration_id,payment_id,route,status,amount_cents,reason,requested_by,attempts,mp_refund_id,mp_error,key_token,pix_key,key_given_at,key_given_by,done_at,done_by,done_note,cancelled_at,cancelled_by,cancel_reason,created_at,updated_at';

function setup(...answers: { body: unknown; status?: number }[]) {
  let n = 0;
  const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
    const next = answers[Math.min(n, answers.length - 1)] ?? { body: [] };
    n += 1;
    return new Response(JSON.stringify(next.body), { status: next.status ?? 200 });
  });
  const store = new SupabaseRefundStore(new RestClient('https://ref.supabase.co/', 'service-role-key', fetchMock as unknown as typeof fetch));
  const sent = (index = 0) => {
    const [url, init] = fetchMock.mock.calls[index]!;
    return { path: String(url).replace('https://ref.supabase.co/rest/v1/', ''), method: init?.method ?? 'GET', body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null };
  };
  return { store, sent, fetchMock };
}

describe('SupabaseRefundStore', () => {
  it('reads a refund into the shape the server uses', async () => {
    const { store, sent } = setup({ body: [ROW] });
    expect(await store.findRefund(ROW.id)).toEqual({
      id: ROW.id,
      eventId: ROW.event_id,
      preRegistrationId: ROW.pre_registration_id,
      paymentId: ROW.payment_id,
      route: 'PIX_TRANSFER',
      status: 'KEY_RECEIVED',
      amountCents: 7000,
      reason: 'não poderá participar',
      requestedBy: 'user-admin',
      attempts: 1,
      mpRefundId: null,
      mpError: 'cannot_refund_order',
      keyToken: ROW.key_token,
      pixKey: 'CPF:52998224725',
      keyGivenAt: ROW.key_given_at,
      keyGivenBy: null,
      doneAt: null,
      doneBy: null,
      doneNote: null,
      cancelledAt: null,
      cancelledBy: null,
      cancelReason: null,
      createdAt: ROW.created_at,
      updatedAt: ROW.updated_at,
    });
    expect(sent().path).toBe(`refunds?id=eq.${ROW.id}&select=${COLUMNS}&limit=1`);
  });

  it('finds by the token of the form and by payment, leaving cancelled ones out', async () => {
    const { store, sent } = setup({ body: [] });
    expect(await store.findRefundByKeyToken(ROW.key_token)).toBeNull();
    expect(await store.findStandingRefund(ROW.payment_id)).toBeNull();
    expect(sent(0).path).toBe(`refunds?key_token=eq.${ROW.key_token}&select=${COLUMNS}&limit=1`);
    expect(sent(1).path).toBe(`refunds?payment_id=eq.${ROW.payment_id}&status=neq.CANCELLED&select=${COLUMNS}&limit=1`);
  });

  it('escapes whatever is put in a filter', async () => {
    const { store, sent } = setup({ body: [] });
    await store.findRefund('x&status=eq.DONE');
    expect(sent().path).toContain('id=eq.x%26status%3Deq.DONE&');
  });

  it('inserts with the moment given, and no key or date unless given', async () => {
    const { store, sent } = setup({ body: [ROW] });
    await store.insertRefund(
      { eventId: ROW.event_id, preRegistrationId: ROW.pre_registration_id, paymentId: ROW.payment_id, route: 'MERCADO_PAGO', status: 'PROCESSING', amountCents: 7000, reason: 'motivo', requestedBy: 'user-admin' },
      NOW,
    );
    expect(sent()).toEqual({
      path: `refunds?select=${COLUMNS}`,
      method: 'POST',
      body: {
        event_id: ROW.event_id,
        pre_registration_id: ROW.pre_registration_id,
        payment_id: ROW.payment_id,
        route: 'MERCADO_PAGO',
        status: 'PROCESSING',
        amount_cents: 7000,
        reason: 'motivo',
        requested_by: 'user-admin',
        key_token: null,
        done_at: null,
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString(),
      },
    });
  });

  it('says so when the payment already has a refund that stands, and passes other failures on', async () => {
    const input = { eventId: 'e', preRegistrationId: 'r', paymentId: 'p', route: 'MERCADO_PAGO' as const, status: 'PROCESSING' as const, amountCents: 1, reason: 'motivo', requestedBy: null };
    await expect(setup({ body: { code: '23505' }, status: 409 }).store.insertRefund(input, NOW)).rejects.toBeInstanceOf(RefundExistsError);
    await expect(setup({ body: { code: '23503' }, status: 409 }).store.insertRefund(input, NOW)).rejects.toThrow('store_failed: 409 23503');
    await expect(setup({ body: [] }).store.insertRefund(input, NOW)).rejects.toThrow('insert returned no row');
  });

  it('changes a refund only while it is in one of the statuses given', async () => {
    const { store, sent } = setup({ body: [{ ...ROW, status: 'DONE' }] }, { body: [] });
    const done = await store.patchRefund(ROW.id, ['KEY_RECEIVED'], { status: 'DONE', doneAt: NOW.toISOString(), doneBy: 'user-admin', doneNote: 'Pix feito', pixKey: null, keyToken: null, mpError: undefined }, NOW);
    expect(done?.status).toBe('DONE');
    expect(sent(0)).toEqual({
      path: `refunds?id=eq.${ROW.id}&status=in.(KEY_RECEIVED)&select=${COLUMNS}`,
      method: 'PATCH',
      // Null erases; what was not given is not sent.
      body: { updated_at: NOW.toISOString(), status: 'DONE', done_at: NOW.toISOString(), done_by: 'user-admin', done_note: 'Pix feito', pix_key: null, key_token: null },
    });
    // Someone moved it first: no row comes back, and that is the answer.
    expect(await store.patchRefund(ROW.id, ['FAILED', 'AWAITING_KEY'], { status: 'CANCELLED' }, NOW)).toBeNull();
    expect(sent(1).path).toContain('status=in.(FAILED,AWAITING_KEY)');
  });

  it('a patch with nothing in it only moves the time it was last looked at', async () => {
    const { store, sent } = setup({ body: [ROW] });
    await store.patchRefund(ROW.id, ['PROCESSING'], {}, NOW);
    expect(sent().body).toEqual({ updated_at: NOW.toISOString() });
  });

  it('lists the refunds of an edition, newest first, with whose they are and how the payment was made', async () => {
    const { store, sent } = setup({
      body: [
        { ...ROW, pre_registration: { full_name: 'Maria Clara', email: 'maria@ufcg.edu.br' }, payment: { paid_at: '2026-11-20T12:00:00', paid_type: 'ticket' } },
        { ...ROW, id: 'x', pre_registration: null, payment: null },
      ],
    });
    const lines = await store.listRefunds(ROW.event_id);
    expect(lines[0]).toMatchObject({ fullName: 'Maria Clara', email: 'maria@ufcg.edu.br', paidAt: '2026-11-20T12:00:00Z', paidWith: 'boleto' });
    expect(lines[1]).toMatchObject({ fullName: '', email: '', paidAt: null, paidWith: 'other' });
    expect(sent().path).toBe(
      `refunds?event_id=eq.${ROW.event_id}&select=${COLUMNS},pre_registration:pre_registrations(full_name,email),payment:payments(paid_at,paid_type:order_snapshot->payments->0->>type)&order=created_at.desc`,
    );
  });

  it('lists what Mercado Pago has not confirmed, stalest first', async () => {
    const { store, sent } = setup({ body: [ROW] });
    await store.listProcessing(NOW, 10);
    expect(sent().path).toBe(`refunds?status=eq.PROCESSING&route=eq.MERCADO_PAGO&updated_at=lt.${encodeURIComponent(NOW.toISOString())}&select=${COLUMNS}&order=updated_at.asc&limit=10`);
  });

  it('erases keys left on refunds that are over, and says how many', async () => {
    const { store, sent } = setup({ body: [{ id: 'a' }, { id: 'b' }] });
    expect(await store.eraseLeftoverKeys(NOW)).toBe(2);
    expect(sent()).toEqual({
      path: 'refunds?status=in.(DONE,CANCELLED)&or=(pix_key.not.is.null,key_token.not.is.null)&select=id',
      method: 'PATCH',
      body: { pix_key: null, key_token: null, updated_at: NOW.toISOString() },
    });
  });

  it('reads who a refund is about, and never the document', async () => {
    const { store, sent } = setup({ body: [{ id: 'r1', full_name: 'Maria Clara', email: 'maria@ufcg.edu.br', locale: 'en', user_id: null, event: { id: 'e1', slug: '2027', name: 'II SIEAmB' } }] });
    expect(await store.findPerson('r1')).toEqual({ registrationId: 'r1', eventId: 'e1', eventSlug: '2027', eventName: 'II SIEAmB', fullName: 'Maria Clara', email: 'maria@ufcg.edu.br', locale: 'en', userId: null });
    expect(sent().path).toBe('pre_registrations?id=eq.r1&select=id,full_name,email,locale,user_id,event:events(id,slug,name)&limit=1');
    expect(sent().path).not.toMatch(/cpf|passport/);
    expect(await setup({ body: [] }).store.findPerson('nope')).toBeNull();
    expect(await setup({ body: [{ id: 'r1', full_name: 'x', email: 'y', locale: 'pt-BR', user_id: null, event: null }] }).store.findPerson('r1')).toBeNull();
  });

  it('reads how a payment was made from the order it keeps', async () => {
    const { store, sent } = setup({ body: [{ paid_type: 'bank_transfer' }] });
    expect(await store.paidWithOf('p1')).toBe('pix');
    expect(sent().path).toBe('payments?id=eq.p1&select=paid_type:order_snapshot->payments->0->>type&limit=1');
    expect(await setup({ body: [{ paid_type: null }] }).store.paidWithOf('p1')).toBe('other');
    expect(await setup({ body: [] }).store.paidWithOf('p1')).toBe('other');
  });

  it('who can act: the administrators of the edition and the owners of the site, each once', async () => {
    const najara = { id: 'u1', email: 'najara@ufcg.edu.br', full_name: 'Najara' };
    const rodrigo = { id: 'u2', email: 'rodrigo@sieamb.org', full_name: 'Rodrigo' };
    const { store, sent } = setup({ body: [{ user: najara }, { user: null }, { user: rodrigo }] }, { body: [rodrigo] });
    expect(await store.listStaff('e1')).toEqual([
      { userId: 'u1', email: 'najara@ufcg.edu.br', fullName: 'Najara' },
      { userId: 'u2', email: 'rodrigo@sieamb.org', fullName: 'Rodrigo' },
    ]);
    expect(sent(0).path).toBe('event_members?event_id=eq.e1&role=eq.ADMIN&select=user:users(id,email,full_name)&order=created_at.asc');
    expect(sent(1).path).toBe('users?is_platform_admin=is.true&select=id,email,full_name&order=created_at.asc');
  });
});
