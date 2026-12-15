import { describe, expect, it } from 'vitest';
import { handleAdmin } from '../admin/handlers';
import { ADMIN, EVENT, NOW, ORGANISER, OTHER_EVENT, PLATFORM, call } from '../admin/testing';
import { ORDER_ID, TOKEN, answer } from '../payments/testing';
import { applyOrderToPayment } from '../payments/sync';
import { SEEN_AT_MERCADO_PAGO, settleAtMercadoPago, sweepRefunds, withRefundWatch } from './flow';
import { KEY_TOKEN, refundedOrder, refusal, setup } from './testing';
import { order } from '../payments/testing';

type World = ReturnType<typeof setup>;
type Json = Record<string, unknown>;

const post = (w: World, action: string, token: string | undefined, data: Json) =>
  handleAdmin(call('POST', action, { token, body: { eventSlug: EVENT.slug, ...data } }), action, w.deps);
const list = async (w: World, token: string) => {
  const response = await handleAdmin(call('GET', 'refunds', { token, query: `?eventSlug=${EVENT.slug}` }), 'refunds', w.deps);
  return { status: response.status, data: (await response.json()) as { canAct: boolean; mercadoPago: boolean; refunds: Json[]; error?: string } };
};
const body = async (response: Response) => (await response.json()) as { refund?: Json; error?: string };
const start = (w: World, id: string, over: Json = {}, token = w.tokens.admin) =>
  post(w, 'refund-start', token, { id, reason: 'não poderá participar', route: 'MERCADO_PAGO', ...over });
const keyForm = (w: World, method: 'GET' | 'POST', token: string, data: Json = {}) =>
  handleAdmin(
    new Request(`https://dev.sieamb.org/api/v1/admin/refund-key${method === 'GET' ? `?token=${token}` : ''}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(method === 'POST' ? { body: JSON.stringify({ token, ...data }) } : {}),
    }),
    'refund-key',
    w.deps,
  );
const calls = (w: World) => w.fetchMock.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${String(url).replace('https://api.mercadopago.com', '')}`);
const idempotencyKeys = (w: World) =>
  w.fetchMock.mock.calls.flatMap(([, init]) => {
    const key = (init?.headers as Record<string, string> | undefined)?.['X-Idempotency-Key'];
    return key ? [key] : [];
  });
const STAFF = [ADMIN.email, PLATFORM.email];
/** The text of the e-mails sent to an address (the outbox erases the text once it is sent). */
const textsTo = (w: World, to: string) => w.sent.filter((m) => m.to === to).map((m) => m.text);
/** Subjects of the e-mails recorded for an address. */
const subjectsTo = (w: World, to: string) => w.outbox.rows.filter((r) => r.to === to).map((r) => r.subject);

// ───────────────────────────── Switched off ─────────────────────────────

describe('where refunds are not switched on', () => {
  it.each(['refunds', 'refund-start', 'refund-check', 'refund-retry', 'refund-switch', 'refund-key-request', 'refund-key-set', 'refund-paid', 'refund-cancel', 'refund-key'])(
    '%s does not exist',
    async (action) => {
      const w = setup();
      const { registration } = w.paid();
      w.deps.refunds = undefined;
      const method = action === 'refunds' ? 'GET' : 'POST';
      const response = await handleAdmin(
        call(method, action, { token: w.tokens.platform, query: `?eventSlug=${EVENT.slug}`, ...(method === 'POST' ? { body: { eventSlug: EVENT.slug, id: registration.id, reason: 'um motivo', route: 'MERCADO_PAGO' } } : {}) }),
        action,
        w.deps,
      );
      expect(response.status).toBe(404);
      expect(w.fetchMock).not.toHaveBeenCalled();
      expect(w.refunds.rows).toEqual([]);
    },
  );

  it('the registrations list says nothing about refunds, and still reads a refunded payment as refunded', async () => {
    const w = setup();
    w.paid('card', { fullName: 'Paga' });
    w.paid('card', { fullName: 'Devolvida', payment: { status: 'REFUNDED' } });
    w.deps.refunds = undefined;
    const response = await handleAdmin(call('GET', 'registrations', { token: w.tokens.admin, query: `?eventSlug=${EVENT.slug}` }), 'registrations', w.deps);
    const data = (await response.json()) as { registrations: Json[]; counts: Json };
    const by = Object.fromEntries(data.registrations.map((r) => [r.fullName as string, r]));
    expect(by.Paga).not.toHaveProperty('canRefund');
    expect(by.Paga).not.toHaveProperty('refund');
    expect(by.Devolvida).toMatchObject({ state: 'REFUNDED', payment: 'REFUNDED', paidCents: null });
    expect(data.counts).toMatchObject({ confirmed: 1, refunded: 1, unpaid: 0 });
  });
});

// ───────────────────────────── Who may do what ─────────────────────────────

describe('who may act', () => {
  it.each(['refund-start', 'refund-check', 'refund-retry', 'refund-switch', 'refund-key-request', 'refund-key-set', 'refund-paid', 'refund-cancel'])(
    'an organiser cannot %s',
    async (action) => {
      const w = setup({ mercadoPago: [refusal('cannot_refund_order')] });
      const { registration } = w.paid();
      await start(w, registration.id);
      const before = JSON.stringify(w.refunds.rows);
      const audits = w.store.audits.length;
      const response = await post(w, action, w.tokens.organiser, { id: registration.id, refundId: w.refunds.rows[0]!.id, reason: 'um motivo qualquer', note: 'pago hoje', route: 'MERCADO_PAGO', type: 'CPF', key: '52998224725' });
      expect(response.status).toBe(403);
      expect(await body(response)).toEqual({ error: 'admin_only' });
      expect(JSON.stringify(w.refunds.rows)).toBe(before);
      expect(w.store.audits).toHaveLength(audits);
    },
  );

  it.each(['refund-start', 'refund-paid'])('%s needs a login, and a role in the edition', async (action) => {
    const w = setup();
    const { registration } = w.paid();
    expect((await post(w, action, undefined, { id: registration.id, reason: 'um motivo' })).status).toBe(401);
    expect((await post(w, action, w.tokens.nobody, { id: registration.id, reason: 'um motivo' })).status).toBe(404);
    expect((await post(w, action, w.tokens.reviewer, { id: registration.id, reason: 'um motivo' })).status).toBe(404);
    expect(w.fetchMock).not.toHaveBeenCalled();
    expect(w.refunds.rows).toEqual([]);
  });

  it('an owner of the site acts like an administrator', async () => {
    const w = setup({ mercadoPago: [answer(refundedOrder(), 201)] });
    const { registration } = w.paid();
    const response = await start(w, registration.id, {}, w.tokens.platform);
    expect(response.status).toBe(201);
    expect((await body(response)).refund).toMatchObject({ status: 'DONE', requestedBy: 'Rodrigo Dono' });
  });

  it('an organiser sees the list, without any Pix key; an administrator sees the key', async () => {
    const w = setup();
    const { registration } = w.paid('boleto');
    await start(w, registration.id, { route: 'PIX_TRANSFER' });
    await post(w, 'refund-key-set', w.tokens.admin, { refundId: w.refunds.rows[0]!.id, type: 'CPF', key: '529.982.247-25' });

    const organiser = await list(w, w.tokens.organiser);
    expect(organiser.status).toBe(200);
    expect(organiser.data.canAct).toBe(false);
    expect(organiser.data.refunds).toHaveLength(1);
    expect(organiser.data.refunds[0]).toMatchObject({ status: 'KEY_RECEIVED', fullName: 'Maria Clara de Souza' });
    expect(organiser.data.refunds[0]).not.toHaveProperty('pixKey');
    expect(JSON.stringify(organiser.data)).not.toContain('52998224725');

    const admin = await list(w, w.tokens.admin);
    expect(admin.data.canAct).toBe(true);
    expect(admin.data.refunds[0]).toMatchObject({ pixKey: { type: 'CPF', value: '52998224725' } });
    // The token of the person's form never leaves the server.
    expect(JSON.stringify(admin.data)).not.toContain(w.refunds.rows[0]!.keyToken!);
    expect((await list(w, w.tokens.reviewer)).status).toBe(404);
  });

  it('a refund of another edition is not found', async () => {
    const w = setup();
    const { registration } = w.paid('boleto');
    await start(w, registration.id, { route: 'PIX_TRANSFER' });
    const refund = w.refunds.rows[0]!;
    refund.eventId = OTHER_EVENT.id;
    for (const action of ['refund-check', 'refund-retry', 'refund-switch', 'refund-key-request', 'refund-key-set', 'refund-paid', 'refund-cancel']) {
      const response = await post(w, action, w.tokens.platform, { refundId: refund.id, reason: 'um motivo', note: 'pago hoje', type: 'CPF', key: '52998224725' });
      expect([action, response.status, (await body(response)).error]).toEqual([action, 404, 'refund_not_found']);
    }
    expect(refund.status).toBe('AWAITING_KEY');
    expect((await list(w, w.tokens.admin)).data.refunds).toEqual([]);
  });

  it('a refund id that is not an id is not found, without a query', async () => {
    const w = setup();
    for (const refundId of ['', 'x', "1' or '1'='1", 42, null]) {
      const response = await post(w, 'refund-cancel', w.tokens.admin, { refundId, reason: 'um motivo' });
      expect(response.status).toBe(404);
    }
  });
});

// ───────────────────────────── Starting ─────────────────────────────

describe('starting a refund through Mercado Pago', () => {
  it('refunds the order, closes the refund, marks the payment and tells everyone', async () => {
    const w = setup({ mercadoPago: [answer(refundedOrder(), 201)] });
    const { registration, payment } = w.paid('card', { userId: 'user-maria' });
    const response = await start(w, registration.id);
    expect(response.status).toBe(201);
    const { refund } = await body(response);
    expect(refund).toMatchObject({
      registrationId: registration.id,
      route: 'MERCADO_PAGO',
      status: 'DONE',
      amountCents: 5000,
      reason: 'não poderá participar',
      askedInPanel: true,
      requestedBy: 'Najara Escarião',
      attempts: 0,
      mpError: null,
      doneBy: null,
      doneAt: NOW.toISOString(),
    });
    // One call, to the refund of this order, with the site's token and a key of this refund.
    expect(calls(w)).toEqual([`POST /v1/orders/${ORDER_ID}/refund`]);
    const [, init] = w.fetchMock.mock.calls[0]!;
    expect(init?.headers).toMatchObject({ Authorization: `Bearer ${TOKEN}`, 'X-Idempotency-Key': `refund-${w.refunds.rows[0]!.id}-0` });
    expect(init?.body).toBeUndefined();
    expect(w.refunds.rows[0]).toMatchObject({ status: 'DONE', mpRefundId: 'REF01', pixKey: null, keyToken: null });
    expect(w.payments.payments.find((p) => p.id === payment.id)).toMatchObject({ status: 'REFUNDED', mpStatus: 'refunded', paidAt: '2026-11-20T12:00:00.000Z' });

    // The person: one e-mail and the notice in the site. Each administrator and owner: the same.
    expect(subjectsTo(w, 'maria@ufcg.edu.br')).toEqual(['Pagamento reembolsado (II SIEAmB)']);
    for (const to of STAFF) expect(subjectsTo(w, to)).toEqual(['Reembolso concluído: Maria Clara de Souza']);
    expect(subjectsTo(w, ORGANISER.email)).toEqual([]);
    expect(w.notices().sort()).toEqual(['user-admin | organiser.refund.done', 'user-maria | refund.done', 'user-root | organiser.refund.done']);
    expect(textsTo(w, 'maria@ufcg.edu.br')[0]).toContain('fatura do cartão');
    // Done at once: nobody is told "started" as well.
    expect(w.mails().join('\n')).not.toContain('Reembolso pedido');

    expect(w.store.audits).toEqual([
      { actorId: ADMIN.id, action: 'refund.start', entity: 'refund', entityId: w.refunds.rows[0]!.id, meta: { eventSlug: EVENT.slug, registrationId: registration.id, route: 'MERCADO_PAGO', reason: 'não poderá participar', amountCents: 5000, status: 'DONE', mpError: null } },
    ]);
  });

  it('the registration then reads as refunded, cannot be refunded again, and is not reminded', async () => {
    const w = setup({ mercadoPago: [answer(refundedOrder(), 201)] });
    const { registration } = w.paid();
    const before = (await (await handleAdmin(call('GET', 'registrations', { token: w.tokens.admin, query: `?eventSlug=${EVENT.slug}` }), 'registrations', w.deps)).json()) as { registrations: Json[] };
    expect(before.registrations[0]).toMatchObject({ state: 'PAID', paidWith: 'card', refund: null, canRefund: true });

    await start(w, registration.id);
    const response = await handleAdmin(call('GET', 'registrations', { token: w.tokens.admin, query: `?eventSlug=${EVENT.slug}` }), 'registrations', w.deps);
    const data = (await response.json()) as { registrations: Json[]; counts: Json };
    expect(data.registrations[0]).toMatchObject({ state: 'REFUNDED', payment: 'REFUNDED', paidCents: null, canRefund: false, refund: { status: 'DONE', route: 'MERCADO_PAGO' } });
    expect(data.counts).toMatchObject({ total: 1, confirmed: 0, unpaid: 0, pending: 0, refunded: 1 });

    const again = await start(w, registration.id);
    expect([again.status, (await body(again)).error]).toEqual([409, 'already_refunded']);
    expect(w.fetchMock).toHaveBeenCalledTimes(1);
    expect(w.refunds.rows).toHaveLength(1);
  });

  it('an organiser sees the refund on the list but is not offered to start one', async () => {
    const w = setup();
    w.paid();
    const response = await handleAdmin(call('GET', 'registrations', { token: w.tokens.organiser, query: `?eventSlug=${EVENT.slug}` }), 'registrations', w.deps);
    expect(((await response.json()) as { registrations: Json[] }).registrations[0]).toMatchObject({ state: 'PAID', canRefund: false });
  });

  it.each([
    ['pix', 'conta de onde o Pix foi enviado'],
    ['boleto', 'sua conta do Mercado Pago'],
  ] as const)('a payment by %s tells the person where the money goes', async (how, sentence) => {
    // The refunded order still says how it was paid, and that is what the e-mail goes by.
    const w = setup({ mercadoPago: [answer(refundedOrder(how), 201)] });
    const { registration } = w.paid(how);
    expect((await start(w, registration.id)).status).toBe(201);
    expect(textsTo(w, 'maria@ufcg.edu.br')[0]).toContain(sentence);
  });

  it('writes to the person in the language of the registration', async () => {
    const w = setup({ mercadoPago: [answer(refundedOrder(), 201)] });
    const { registration } = w.paid('card', { locale: 'en' });
    await start(w, registration.id);
    expect(subjectsTo(w, 'maria@ufcg.edu.br')).toEqual(['Payment refunded (II SIEAmB)']);
    // The organisers are always written to in Portuguese.
    expect(subjectsTo(w, ADMIN.email)).toEqual(['Reembolso concluído: Maria Clara de Souza']);
  });

  it('a refund of a test registration stays among test accounts', async () => {
    const w = setup({ mercadoPago: [answer(refundedOrder(), 201)] });
    w.refunds.staff.push({ eventId: EVENT.id, userId: 'user-e2e', email: 'e2e+run1-admin@sieamb.org', fullName: 'Teste Admin' });
    const { registration } = w.paid('card', { email: 'e2e+run1-maria@sieamb.org' });
    await start(w, registration.id);
    expect(w.outbox.rows.map((r) => r.to).sort()).toEqual(['e2e+run1-admin@sieamb.org', 'e2e+run1-maria@sieamb.org']);
    expect(w.outbox.notifications.map((n) => n.userId)).toEqual(['user-e2e']);
    // And test addresses are recorded, never mailed.
    expect(w.sent).toEqual([]);
  });

  it('accepted but not finished yet: stays in processing, and the organisers are told once', async () => {
    const w = setup({ mercadoPago: [answer(order({ status: 'processed', status_detail: 'partially_refunded' }), 201)] });
    const { registration, payment } = w.paid();
    const response = await start(w, registration.id);
    expect(response.status).toBe(201);
    expect((await body(response)).refund).toMatchObject({ status: 'PROCESSING', mpError: null });
    expect(w.payments.payments.find((p) => p.id === payment.id)!.status).toBe('APPROVED');
    expect(subjectsTo(w, 'maria@ufcg.edu.br')).toEqual([]);
    for (const to of STAFF) expect(subjectsTo(w, to)).toEqual(['Reembolso pedido: Maria Clara de Souza']);
    expect(w.notices().sort()).toEqual(['user-admin | organiser.refund.started', 'user-root | organiser.refund.started']);
  });

  it.each([
    ['cannot_refund_order', 409, 'saldo insuficiente'],
    ['refund_amount_exceeds', 400, 'maior que o disponível'],
    ['order_not_found', 404, 'não encontrou este pedido'],
    ['invalid_credentials', 401, 'recusou as credenciais'],
    ['forbidden', 403, 'recusou as credenciais'],
    ['some_new_code', 400, 'não detalhou o motivo'],
  ])('a refusal (%s) leaves the payment paid, records the code and tells the organisers what to do', async (code, status, words) => {
    const w = setup({ mercadoPago: [refusal(code, status)] });
    const { registration, payment } = w.paid();
    const response = await start(w, registration.id);
    expect(response.status).toBe(201);
    expect((await body(response)).refund).toMatchObject({ status: 'FAILED', mpError: code, attempts: 1 });
    expect(w.payments.payments.find((p) => p.id === payment.id)).toMatchObject({ status: 'APPROVED', mpStatus: 'processed' });
    // The person hears nothing about a refund that did not happen.
    expect(subjectsTo(w, 'maria@ufcg.edu.br')).toEqual([]);
    for (const to of STAFF) expect(subjectsTo(w, to)).toEqual(['Reembolso recusado pelo Mercado Pago: Maria Clara de Souza']);
    const text = textsTo(w, ADMIN.email)[0]!;
    expect(text).toContain(words);
    expect(text).toContain(`código ${code}`);
    expect(w.notices().sort()).toEqual(['user-admin | organiser.refund.failed', 'user-root | organiser.refund.failed']);
    expect(w.logs.map((l) => l.event)).toContain('refund_refused');
  });

  it('a refusal with no code in the answer keeps the HTTP status as the code', async () => {
    const w = setup({ mercadoPago: [new Response('<html>nope</html>', { status: 400 })] });
    const { registration } = w.paid();
    expect((await body(await start(w, registration.id))).refund).toMatchObject({ status: 'FAILED', mpError: 'http_400' });
  });

  it.each([
    ['a network failure', new Error('socket hang up')],
    ['an error on their side', new Response('oops', { status: 500 })],
    ['a gateway that gave up', new Response('', { status: 504 })],
    ['too many requests', refusal('too_many_requests', 429)],
  ])('%s is not a refusal: nobody knows whether the money moved', async (_name, outcome) => {
    const w = setup({ mercadoPago: [outcome] });
    const { registration, payment } = w.paid();
    const response = await start(w, registration.id);
    expect(response.status).toBe(201);
    expect((await body(response)).refund).toMatchObject({ status: 'PROCESSING', mpError: 'no_answer', attempts: 0 });
    expect(w.payments.payments.find((p) => p.id === payment.id)!.status).toBe('APPROVED');
    expect(subjectsTo(w, 'maria@ufcg.edu.br')).toEqual([]);
    for (const to of STAFF) expect(subjectsTo(w, to)).toEqual(['Reembolso sem resposta do Mercado Pago: Maria Clara de Souza']);
    // It cannot be given up or moved to Pix while Mercado Pago may still pay it.
    const id = w.refunds.rows[0]!.id;
    for (const action of ['refund-cancel', 'refund-switch']) {
      const blocked = await post(w, action, w.tokens.admin, { refundId: id, reason: 'um motivo' });
      expect([action, blocked.status, (await body(blocked)).error]).toEqual([action, 409, 'wrong_step']);
    }
    expect(w.refunds.rows[0]!.status).toBe('PROCESSING');
  });

  it('an order that no longer says how it was paid gets the general sentence, not a wrong one', async () => {
    const w = setup({ mercadoPago: [answer(refundedOrder('card', { transactions: { payments: [], refunds: [] } }), 201)] });
    const { registration } = w.paid('pix');
    await start(w, registration.id);
    expect(textsTo(w, 'maria@ufcg.edu.br')[0]).toContain('mesmo meio usado no pagamento');
  });

  it('"already refunded" from Mercado Pago is read as done, not as a refusal', async () => {
    const w = setup({ mercadoPago: [refusal('order_already_refunded', 409), answer(refundedOrder())] });
    const { registration, payment } = w.paid();
    expect((await body(await start(w, registration.id))).refund).toMatchObject({ status: 'DONE', attempts: 0 });
    expect(calls(w)).toEqual([`POST /v1/orders/${ORDER_ID}/refund`, `GET /v1/orders/${ORDER_ID}`]);
    expect(w.payments.payments.find((p) => p.id === payment.id)!.status).toBe('REFUNDED');
    expect(subjectsTo(w, 'maria@ufcg.edu.br')).toEqual(['Pagamento reembolsado (II SIEAmB)']);
  });

  it('"refund already in process" keeps it in processing', async () => {
    const w = setup({ mercadoPago: [refusal('order_refund_already_in_process', 409), answer(order())] });
    const { registration } = w.paid();
    expect((await body(await start(w, registration.id))).refund).toMatchObject({ status: 'PROCESSING', attempts: 0 });
    expect(w.mails()).toEqual([]);
  });
});

describe('what cannot be started', () => {
  it.each([
    ['no reason', { reason: '' }, 400, 'reason_required'],
    ['a reason of four letters', { reason: 'erro' }, 400, 'reason_required'],
    ['a reason that is only spaces', { reason: '        ' }, 400, 'reason_required'],
    ['no route', { route: undefined }, 400, 'route_not_allowed'],
    ['a route that does not exist', { route: 'CASH' }, 400, 'route_not_allowed'],
  ])('%s', async (_name, over, status, error) => {
    const w = setup();
    const { registration } = w.paid();
    const response = await start(w, registration.id, over);
    expect([response.status, (await body(response)).error]).toEqual([status, error]);
    expect(w.fetchMock).not.toHaveBeenCalled();
    expect(w.refunds.rows).toEqual([]);
    expect(w.store.audits).toEqual([]);
    expect(w.mails()).toEqual([]);
  });

  it.each([
    ['never paid', []],
    ['with a boleto still open', [{ status: 'PENDING' as const }]],
    ['whose payment was refused', [{ status: 'REJECTED' as const }]],
  ])('a registration %s has nothing to refund', async (_name, payments) => {
    const w = setup();
    const registration = w.store.seed();
    for (const p of payments) w.payments.seed({ eventId: EVENT.id, preRegistrationId: registration.id, mpOrderId: ORDER_ID, ...p });
    const response = await start(w, registration.id);
    expect([response.status, (await body(response)).error]).toEqual([409, 'nothing_to_refund']);
    expect(w.fetchMock).not.toHaveBeenCalled();
    expect(w.refunds.rows).toEqual([]);
  });

  it('a registration confirmed by hand, with no payment, has nothing to refund', async () => {
    const w = setup();
    const registration = w.store.seed({ manualStatus: 'CONFIRMED', manualReason: 'pagou em dinheiro' });
    const response = await start(w, registration.id);
    expect([response.status, (await body(response)).error]).toEqual([409, 'nothing_to_refund']);
  });

  it('a registration that does not exist, was removed, or is of another edition is not found', async () => {
    const w = setup();
    const removed = w.paid('card', { deletedAt: NOW.toISOString() });
    const elsewhere = w.paid('card', { eventId: OTHER_EVENT.id });
    for (const id of ['reg-nope', '', removed.registration.id, elsewhere.registration.id]) {
      const response = await start(w, id);
      expect([response.status, (await body(response)).error]).toEqual([404, 'registration_not_found']);
    }
    expect(w.fetchMock).not.toHaveBeenCalled();
    expect(w.refunds.rows).toEqual([]);
  });

  it('a second refund of the same payment is refused while the first stands, whatever its step', async () => {
    const w = setup({ mercadoPago: [refusal('cannot_refund_order')] });
    const { registration } = w.paid();
    await start(w, registration.id);
    const second = await start(w, registration.id);
    expect([second.status, (await body(second)).error]).toEqual([409, 'refund_exists']);
    expect(w.fetchMock).toHaveBeenCalledTimes(1);
    expect(w.refunds.rows).toHaveLength(1);
  });

  it('two requests at the same moment refund once', async () => {
    const w = setup({ mercadoPago: [answer(refundedOrder(), 201)] });
    const { registration } = w.paid();
    const [a, b] = await Promise.all([start(w, registration.id), start(w, registration.id, {}, w.tokens.platform)]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(w.fetchMock).toHaveBeenCalledTimes(1);
    expect(w.refunds.rows).toHaveLength(1);
    expect(subjectsTo(w, 'maria@ufcg.edu.br')).toHaveLength(1);
  });

  it('after a cancelled refund, a new one can be started', async () => {
    const w = setup({ mercadoPago: [refusal('cannot_refund_order'), answer(refundedOrder(), 201)] });
    const { registration } = w.paid();
    await start(w, registration.id);
    await post(w, 'refund-cancel', w.tokens.admin, { refundId: w.refunds.rows[0]!.id, reason: 'pedido feito por engano' });
    const again = await start(w, registration.id);
    expect(again.status).toBe(201);
    expect(w.refunds.rows.map((r) => r.status)).toEqual(['CANCELLED', 'DONE']);
    // A new refund is a new request to Mercado Pago, with its own key.
    expect(new Set(idempotencyKeys(w)).size).toBe(2);
  });

  it('without Mercado Pago set up, or without an order, only the Pix route is offered', async () => {
    const w = setup({ accessToken: null });
    const { registration } = w.paid('card');
    const response = await start(w, registration.id);
    expect([response.status, (await body(response)).error]).toEqual([503, 'mercado_pago_unavailable']);
    expect((await list(w, w.tokens.admin)).data.mercadoPago).toBe(false);

    const w2 = setup();
    const noOrder = w2.paid('card', { payment: { mpOrderId: null } });
    const second = await start(w2, noOrder.registration.id);
    expect([second.status, (await body(second)).error]).toEqual([503, 'mercado_pago_unavailable']);
    expect(w2.fetchMock).not.toHaveBeenCalled();
    expect(w2.refunds.rows).toEqual([]);
  });

  it.each(['card', 'pix', 'account', 'other'] as const)('a payment by %s cannot go straight to a Pix transfer', async (how) => {
    const w = setup();
    const { registration } = w.paid(how);
    const response = await start(w, registration.id, { route: 'PIX_TRANSFER' });
    expect([response.status, (await body(response)).error]).toEqual([400, 'route_not_allowed']);
    expect(w.refunds.rows).toEqual([]);
    expect(w.mails()).toEqual([]);
  });
});

// ───────────────────────────── After a refusal ─────────────────────────────

describe('trying again', () => {
  it('after a refusal it is a new request, with a new key; success closes it', async () => {
    const w = setup({ mercadoPago: [refusal('cannot_refund_order'), answer(refundedOrder(), 201)] });
    const { registration, payment } = w.paid();
    await start(w, registration.id);
    const id = w.refunds.rows[0]!.id;
    const response = await post(w, 'refund-retry', w.tokens.platform, { refundId: id });
    expect(response.status).toBe(200);
    expect((await body(response)).refund).toMatchObject({ status: 'DONE', attempts: 1, mpError: null });
    expect(idempotencyKeys(w)).toEqual([`refund-${id}-0`, `refund-${id}-1`]);
    expect(w.payments.payments.find((p) => p.id === payment.id)!.status).toBe('REFUNDED');
    expect(subjectsTo(w, ADMIN.email)).toEqual(['Reembolso recusado pelo Mercado Pago: Maria Clara de Souza', 'Reembolso concluído: Maria Clara de Souza']);
    expect(w.store.audits.map((a) => [a.actorId, a.action, a.meta.status])).toEqual([[ADMIN.id, 'refund.start', 'FAILED'], [PLATFORM.id, 'refund.retry', 'DONE']]);
  });

  it('a second refusal is told again, not swallowed as a repeated e-mail', async () => {
    const w = setup({ mercadoPago: [refusal('cannot_refund_order'), refusal('cannot_refund_order')] });
    const { registration } = w.paid();
    await start(w, registration.id);
    const response = await post(w, 'refund-retry', w.tokens.admin, { refundId: w.refunds.rows[0]!.id });
    expect((await body(response)).refund).toMatchObject({ status: 'FAILED', attempts: 2 });
    expect(subjectsTo(w, ADMIN.email)).toEqual(Array(2).fill('Reembolso recusado pelo Mercado Pago: Maria Clara de Souza'));
  });

  it('with no answer yet it is the same request again, with the same key, and the notice is not repeated', async () => {
    const w = setup({ mercadoPago: [new Error('timeout'), new Error('timeout'), answer(refundedOrder(), 201)] });
    const { registration } = w.paid();
    await start(w, registration.id);
    const id = w.refunds.rows[0]!.id;
    expect((await body(await post(w, 'refund-retry', w.tokens.admin, { refundId: id }))).refund).toMatchObject({ status: 'PROCESSING', mpError: 'no_answer' });
    expect(subjectsTo(w, ADMIN.email)).toEqual(['Reembolso sem resposta do Mercado Pago: Maria Clara de Souza']);
    expect((await body(await post(w, 'refund-retry', w.tokens.admin, { refundId: id }))).refund).toMatchObject({ status: 'DONE' });
    expect(idempotencyKeys(w)).toEqual(Array(3).fill(`refund-${id}-0`));
  });

  it.each(['AWAITING_KEY', 'KEY_RECEIVED', 'DONE', 'CANCELLED'] as const)('cannot be tried again from %s', async (status) => {
    const w = setup({ mercadoPago: [refusal('cannot_refund_order')] });
    const { registration } = w.paid();
    await start(w, registration.id);
    Object.assign(w.refunds.rows[0]!, { status, route: status === 'DONE' || status === 'CANCELLED' ? 'MERCADO_PAGO' : 'PIX_TRANSFER' });
    const response = await post(w, 'refund-retry', w.tokens.admin, { refundId: w.refunds.rows[0]!.id });
    expect([response.status, (await body(response)).error]).toEqual([409, 'wrong_step']);
    expect(w.fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('checking at Mercado Pago', () => {
  it('closes a refund that went through while nobody was looking', async () => {
    const w = setup({ mercadoPago: [new Error('timeout'), answer(refundedOrder())] });
    const { registration, payment } = w.paid();
    await start(w, registration.id);
    const response = await post(w, 'refund-check', w.tokens.admin, { refundId: w.refunds.rows[0]!.id });
    expect((await body(response)).refund).toMatchObject({ status: 'DONE' });
    expect(calls(w)[1]).toBe(`GET /v1/orders/${ORDER_ID}`);
    expect(w.payments.payments.find((p) => p.id === payment.id)!.status).toBe('REFUNDED');
    expect(subjectsTo(w, 'maria@ufcg.edu.br')).toEqual(['Pagamento reembolsado (II SIEAmB)']);
  });

  it('changes nothing when the order is still paid', async () => {
    const w = setup({ mercadoPago: [refusal('cannot_refund_order'), answer(order())] });
    const { registration } = w.paid();
    await start(w, registration.id);
    const mails = w.mails().length;
    expect((await body(await post(w, 'refund-check', w.tokens.admin, { refundId: w.refunds.rows[0]!.id }))).refund).toMatchObject({ status: 'FAILED', mpError: 'cannot_refund_order' });
    expect(w.mails()).toHaveLength(mails);
  });

  it('a refund that is over is answered without asking Mercado Pago', async () => {
    const w = setup({ mercadoPago: [answer(refundedOrder(), 201)] });
    const { registration } = w.paid();
    await start(w, registration.id);
    expect((await body(await post(w, 'refund-check', w.tokens.admin, { refundId: w.refunds.rows[0]!.id }))).refund).toMatchObject({ status: 'DONE' });
    expect(w.fetchMock).toHaveBeenCalledTimes(1);
  });
});

// ───────────────────────────── The Pix route ─────────────────────────────

/** A refund Mercado Pago refused, then moved to the Pix route. */
async function switched(how: 'card' | 'pix' | 'boleto' = 'card') {
  const w = setup({ mercadoPago: [refusal('cannot_refund_order'), answer(order())] });
  const made = w.paid(how, { userId: 'user-maria' });
  await start(w, made.registration.id);
  const response = await post(w, 'refund-switch', w.tokens.admin, { refundId: w.refunds.rows[0]!.id });
  return { w, ...made, response, refund: () => w.refunds.rows[0]! };
}

describe('paying back by Pix after a refusal', () => {
  it('asks the person for a key, by a link nobody can guess, and tells the organisers', async () => {
    const { w, response, refund, payment } = await switched();
    expect(response.status).toBe(200);
    expect((await body(response)).refund).toMatchObject({ status: 'AWAITING_KEY', route: 'PIX_TRANSFER', pixKey: null });
    expect(refund().keyToken).toMatch(KEY_TOKEN);
    // The order was read once more before deciding, and it is still paid.
    expect(calls(w)).toEqual([`POST /v1/orders/${ORDER_ID}/refund`, `GET /v1/orders/${ORDER_ID}`]);
    expect(w.payments.payments.find((p) => p.id === payment.id)!.status).toBe('APPROVED');
    const mail = w.sent.find((m) => m.to === 'maria@ufcg.edu.br')!;
    expect(mail.subject).toBe('Reembolso da inscrição: informe sua chave Pix (II SIEAmB)');
    expect(mail.text).toContain(`https://dev.sieamb.org/2027/reembolso/chave?t=${refund().keyToken}`);
    expect(subjectsTo(w, ADMIN.email).at(-1)).toBe('Reembolso por Pix: chave pedida a Maria Clara de Souza');
    expect(w.notices()).toEqual(expect.arrayContaining(['user-maria | refund.keyRequest', 'user-admin | organiser.refund.keyRequested', 'user-root | organiser.refund.keyRequested']));
    // The link goes to the person only.
    for (const sent of w.sent.filter((m) => m.to !== 'maria@ufcg.edu.br')) expect(sent.text).not.toContain(refund().keyToken!);
  });

  it('is refused when Mercado Pago turns out to have refunded it after all', async () => {
    const w = setup({ mercadoPago: [refusal('cannot_refund_order'), answer(refundedOrder())] });
    const { registration } = w.paid();
    await start(w, registration.id);
    const response = await post(w, 'refund-switch', w.tokens.admin, { refundId: w.refunds.rows[0]!.id });
    expect([response.status, (await body(response)).error]).toEqual([409, 'already_refunded']);
    // Nobody is asked for a key, and the refund is closed as done by Mercado Pago.
    expect(w.refunds.rows[0]).toMatchObject({ status: 'DONE', route: 'MERCADO_PAGO', keyToken: null });
    expect(w.mails().join('\n')).not.toContain('chave Pix');
  });

  it('is refused while Mercado Pago does not answer: nobody knows where the money is', async () => {
    const w = setup({ mercadoPago: [refusal('cannot_refund_order'), new Error('timeout')] });
    const { registration } = w.paid();
    await start(w, registration.id);
    const response = await post(w, 'refund-switch', w.tokens.admin, { refundId: w.refunds.rows[0]!.id });
    expect([response.status, (await body(response)).error]).toEqual([503, 'mercado_pago_unavailable']);
    expect(w.refunds.rows[0]).toMatchObject({ status: 'FAILED', route: 'MERCADO_PAGO', keyToken: null });
  });

  it.each(['PROCESSING', 'AWAITING_KEY', 'KEY_RECEIVED', 'DONE', 'CANCELLED'] as const)('is only possible after a refusal, not from %s', async (status) => {
    const w = setup({ mercadoPago: [refusal('cannot_refund_order')] });
    const { registration } = w.paid();
    await start(w, registration.id);
    w.refunds.rows[0]!.status = status;
    const response = await post(w, 'refund-switch', w.tokens.admin, { refundId: w.refunds.rows[0]!.id });
    expect([response.status, (await body(response)).error]).toEqual([409, 'wrong_step']);
  });
});

describe('a boleto, straight to the Pix route', () => {
  it('asks for the key without calling Mercado Pago', async () => {
    const w = setup();
    const { registration, payment } = w.paid('boleto');
    const response = await start(w, registration.id, { route: 'PIX_TRANSFER' });
    expect(response.status).toBe(201);
    expect((await body(response)).refund).toMatchObject({ status: 'AWAITING_KEY', route: 'PIX_TRANSFER' });
    expect(w.fetchMock).not.toHaveBeenCalled();
    expect(w.payments.payments.find((p) => p.id === payment.id)!.status).toBe('APPROVED');
    expect(subjectsTo(w, 'maria@ufcg.edu.br')).toEqual(['Reembolso da inscrição: informe sua chave Pix (II SIEAmB)']);
    for (const to of STAFF) expect(subjectsTo(w, to)).toEqual(['Reembolso por Pix: chave pedida a Maria Clara de Souza']);
  });

  it('works where Mercado Pago is not set up', async () => {
    const w = setup({ accessToken: null });
    const { registration } = w.paid('boleto');
    expect((await start(w, registration.id, { route: 'PIX_TRANSFER' })).status).toBe(201);
  });
});

describe('the form where the person gives the key', () => {
  it('shows a first name and the amount, and nothing else about the person', async () => {
    const { w, refund } = await switched();
    const response = await keyForm(w, 'GET', refund().keyToken!);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ eventName: 'II SIEAmB', firstName: 'Maria', amountCents: 5000, received: false });
  });

  it('records the key, tells the person and the organisers, and never sends the key back or by e-mail', async () => {
    const { w, refund } = await switched();
    const token = refund().keyToken!;
    const response = await keyForm(w, 'POST', token, { type: 'PHONE', key: '(83) 98114-8861' });
    expect(response.status).toBe(200);
    const answered = await response.json();
    expect(answered).toEqual({ eventName: 'II SIEAmB', firstName: 'Maria', amountCents: 5000, received: true });
    expect(refund()).toMatchObject({ status: 'KEY_RECEIVED', pixKey: 'PHONE:+5583981148861', keyGivenBy: null, keyGivenAt: NOW.toISOString(), keyToken: token });
    expect(subjectsTo(w, 'maria@ufcg.edu.br').at(-1)).toBe('Chave Pix recebida (II SIEAmB)');
    expect(subjectsTo(w, ADMIN.email).at(-1)).toBe('Reembolso por Pix: chave recebida de Maria Clara de Souza');
    expect(w.notices()).toEqual(expect.arrayContaining(['user-maria | refund.keyReceived', 'user-admin | organiser.refund.keyReceived']));
    const everything = JSON.stringify([w.outbox.rows, w.sent, w.outbox.notifications, w.logs, w.store.audits, answered]);
    expect(everything).not.toContain('83981148861');
    // Nobody logged in did this: there is no audit line, only the log.
    expect(w.store.audits.map((a) => a.action)).toEqual(['refund.start', 'refund.switch_to_pix']);
    expect(w.logs.find((l) => l.event === 'refund_key_received')!.data).toMatchObject({ by: 'person', corrected: false });
  });

  it('can be corrected until the refund is paid, and the organisers are told again', async () => {
    const { w, refund } = await switched();
    const token = refund().keyToken!;
    await keyForm(w, 'POST', token, { type: 'PHONE', key: '83981148861' });
    w.clock.now = new Date(NOW.getTime() + 60_000);
    const again = await keyForm(w, 'POST', token, { type: 'CPF', key: '529.982.247-25' });
    expect(again.status).toBe(200);
    expect(refund()).toMatchObject({ status: 'KEY_RECEIVED', pixKey: 'CPF:52998224725' });
    expect(subjectsTo(w, ADMIN.email).filter((s) => s.includes('chave recebida'))).toHaveLength(2);
    expect(subjectsTo(w, 'maria@ufcg.edu.br').filter((s) => s.includes('Chave Pix recebida'))).toHaveLength(2);
    expect((await (await keyForm(w, 'GET', token)).json())).toMatchObject({ received: true });
  });

  it.each([
    [{ type: 'CPF', key: '111.111.111-11' }],
    [{ type: 'EMAIL', key: 'maria' }],
    [{ type: 'PHONE', key: '123' }],
    [{ type: 'RANDOM', key: 'abc' }],
    [{ type: 'CNPJ', key: '11222333000181' }],
    [{ key: '52998224725' }],
    [{ type: 'CPF' }],
    [{}],
  ])('refuses %j and keeps waiting', async (data) => {
    const { w, refund } = await switched();
    const mails = w.mails().length;
    const response = await keyForm(w, 'POST', refund().keyToken!, data);
    expect([response.status, ((await response.json()) as Json).error]).toEqual([400, 'invalid_pix_key']);
    expect(refund()).toMatchObject({ status: 'AWAITING_KEY', pixKey: null });
    expect(w.mails()).toHaveLength(mails);
  });

  it.each(['', 'nope', '00000000-0000-4000-8000-000000000000', "' or 1=1 --"])('a link that is not one (%s) is not found', async (token) => {
    const { w } = await switched();
    expect((await keyForm(w, 'GET', token)).status).toBe(404);
    expect((await keyForm(w, 'POST', token, { type: 'CPF', key: '52998224725' })).status).toBe(404);
    expect(w.refunds.rows[0]!.pixKey).toBeNull();
  });

  it('stops working once the refund is paid or cancelled', async () => {
    for (const end of ['paid', 'cancelled'] as const) {
      const { w, refund } = await switched();
      const token = refund().keyToken!;
      await keyForm(w, 'POST', token, { type: 'CPF', key: '52998224725' });
      if (end === 'paid') await post(w, 'refund-paid', w.tokens.admin, { refundId: refund().id, note: 'Pix feito em 15/12' });
      else await post(w, 'refund-cancel', w.tokens.admin, { refundId: refund().id, reason: 'a pessoa desistiu' });
      expect((await keyForm(w, 'GET', token)).status).toBe(404);
      const late = await keyForm(w, 'POST', token, { type: 'EMAIL', key: 'outra@ufcg.edu.br' });
      expect(late.status).toBe(404);
      expect(refund().pixKey).toBeNull();
    }
  });

  it('does not exist for a refund that is not on the Pix route', async () => {
    const w = setup({ mercadoPago: [refusal('cannot_refund_order')] });
    const { registration } = w.paid();
    await start(w, registration.id);
    // Even if a token were left on it.
    w.refunds.rows[0]!.keyToken = '11111111-1111-4111-8111-111111111111';
    expect((await keyForm(w, 'GET', '11111111-1111-4111-8111-111111111111')).status).toBe(404);
  });

  it('answers only to GET and POST', async () => {
    const { w, refund } = await switched();
    const response = await handleAdmin(new Request(`https://dev.sieamb.org/api/v1/admin/refund-key?token=${refund().keyToken}`, { method: 'DELETE' }), 'refund-key', w.deps);
    expect(response.status).toBe(405);
  });
});

describe('an administrator types the key for the person', () => {
  it('records it, tells the organisers who did it, and keeps the key out of the audit line', async () => {
    const { w, refund } = await switched();
    const personMails = subjectsTo(w, 'maria@ufcg.edu.br').length;
    const response = await post(w, 'refund-key-set', w.tokens.platform, { refundId: refund().id, type: 'EMAIL', key: 'Maria@UFCG.edu.br' });
    expect(response.status).toBe(200);
    expect((await body(response)).refund).toMatchObject({ status: 'KEY_RECEIVED', pixKey: { type: 'EMAIL', value: 'maria@ufcg.edu.br' }, keyGivenBy: 'Rodrigo Dono' });
    expect(textsTo(w, ADMIN.email).at(-1)).toContain('Rodrigo Dono registrou a chave Pix de Maria Clara de Souza');
    // The person did not give it on the form, so they get no "we received your key".
    expect(subjectsTo(w, 'maria@ufcg.edu.br')).toHaveLength(personMails);
    const audit = w.store.audits.at(-1)!;
    expect(audit).toMatchObject({ actorId: PLATFORM.id, action: 'refund.key_set', meta: { status: 'KEY_RECEIVED', route: 'PIX_TRANSFER' } });
    expect(JSON.stringify(w.store.audits)).not.toContain('maria@ufcg.edu.br');
  });

  it('refuses a key that is not one, and a refund that is not waiting for one', async () => {
    const { w, refund } = await switched();
    const bad = await post(w, 'refund-key-set', w.tokens.admin, { refundId: refund().id, type: 'CPF', key: '123' });
    expect([bad.status, (await body(bad)).error]).toEqual([400, 'invalid_pix_key']);
    expect(refund().status).toBe('AWAITING_KEY');

    const w2 = setup({ mercadoPago: [refusal('cannot_refund_order')] });
    const { registration } = w2.paid();
    await start(w2, registration.id);
    const wrong = await post(w2, 'refund-key-set', w2.tokens.admin, { refundId: w2.refunds.rows[0]!.id, type: 'CPF', key: '52998224725' });
    expect([wrong.status, (await body(wrong)).error]).toEqual([409, 'wrong_step']);
    expect(w2.refunds.rows[0]!.pixKey).toBeNull();
  });
});

describe('asking for the key again', () => {
  it('sends the same link once more, each time it is asked', async () => {
    const { w, refund } = await switched();
    const token = refund().keyToken!;
    w.clock.now = new Date(NOW.getTime() + 3_600_000);
    expect((await post(w, 'refund-key-request', w.tokens.admin, { refundId: refund().id })).status).toBe(200);
    w.clock.now = new Date(NOW.getTime() + 7_200_000);
    expect((await post(w, 'refund-key-request', w.tokens.admin, { refundId: refund().id })).status).toBe(200);
    const requests = w.sent.filter((m) => m.to === 'maria@ufcg.edu.br' && m.subject.includes('informe sua chave Pix'));
    expect(requests).toHaveLength(3);
    for (const mail of requests) expect(mail.text).toContain(token);
    expect(refund().keyToken).toBe(token);
    // The organisers are not written to again for a reminder one of them sent.
    expect(subjectsTo(w, ADMIN.email).filter((s) => s.includes('chave pedida'))).toHaveLength(1);
  });

  it('only while the key has not arrived', async () => {
    const { w, refund } = await switched();
    await keyForm(w, 'POST', refund().keyToken!, { type: 'CPF', key: '52998224725' });
    const response = await post(w, 'refund-key-request', w.tokens.admin, { refundId: refund().id });
    expect([response.status, (await body(response)).error]).toEqual([409, 'wrong_step']);
  });
});

describe('marking the Pix as paid', () => {
  const ready = async () => {
    const world = await switched();
    await keyForm(world.w, 'POST', world.refund().keyToken!, { type: 'CPF', key: '52998224725' });
    return world;
  };

  it('closes the refund, marks the payment refunded, erases the key and tells everyone', async () => {
    const { w, refund, payment, registration } = await ready();
    const response = await post(w, 'refund-paid', w.tokens.platform, { refundId: refund().id, note: '  Pix feito em 15/12,   comprovante 123  ' });
    expect(response.status).toBe(200);
    expect((await body(response)).refund).toMatchObject({ status: 'DONE', route: 'PIX_TRANSFER', doneBy: 'Rodrigo Dono', doneNote: 'Pix feito em 15/12, comprovante 123', pixKey: null });
    expect(refund()).toMatchObject({ status: 'DONE', pixKey: null, keyToken: null, doneBy: PLATFORM.id });
    // Mercado Pago still shows the order as paid: only our status says refunded.
    expect(w.payments.payments.find((p) => p.id === payment.id)).toMatchObject({ status: 'REFUNDED', mpStatus: 'processed' });
    expect(subjectsTo(w, 'maria@ufcg.edu.br').at(-1)).toBe('Reembolso pago por Pix (II SIEAmB)');
    expect(subjectsTo(w, ADMIN.email).at(-1)).toBe('Reembolso por Pix pago: Maria Clara de Souza');
    expect(w.notices()).toEqual(expect.arrayContaining(['user-maria | refund.paid', 'user-admin | organiser.refund.paid', 'user-root | organiser.refund.paid']));
    expect(w.store.audits.at(-1)).toMatchObject({ actorId: PLATFORM.id, action: 'refund.paid', meta: { note: 'Pix feito em 15/12, comprovante 123', status: 'DONE', route: 'PIX_TRANSFER' } });
    expect(JSON.stringify([w.outbox.rows, w.sent, w.store.audits, w.logs])).not.toContain('52998224725');

    const listed = (await (await handleAdmin(call('GET', 'registrations', { token: w.tokens.admin, query: `?eventSlug=${EVENT.slug}` }), 'registrations', w.deps)).json()) as { registrations: Json[] };
    expect(listed.registrations.find((r) => r.id === registration.id)).toMatchObject({ state: 'REFUNDED', canRefund: false });
  });

  it('a later reading of the order at Mercado Pago does not turn it back into paid', async () => {
    const { w, refund, payment } = await ready();
    await post(w, 'refund-paid', w.tokens.admin, { refundId: refund().id, note: 'Pix feito em 15/12' });
    const current = (await w.payments.findPaymentById(payment.id))!;
    const after = await applyOrderToPayment(current, order(), w.payments, NOW, withRefundWatch(w.refundDeps));
    expect(after.status).toBe('REFUNDED');
    expect(refund().status).toBe('DONE');
    expect(refund().route).toBe('PIX_TRANSFER');
  });

  it.each([{}, { note: '' }, { note: 'ok' }, { note: '      ' }])('needs a note saying when and how (%j)', async (data) => {
    const { w, refund, payment } = await ready();
    const response = await post(w, 'refund-paid', w.tokens.admin, { refundId: refund().id, ...data });
    expect([response.status, (await body(response)).error]).toEqual([400, 'reason_required']);
    expect(refund()).toMatchObject({ status: 'KEY_RECEIVED', pixKey: 'CPF:52998224725' });
    expect(w.payments.payments.find((p) => p.id === payment.id)!.status).toBe('APPROVED');
  });

  it.each(['PROCESSING', 'FAILED', 'AWAITING_KEY', 'DONE', 'CANCELLED'] as const)('cannot be marked from %s', async (status) => {
    const { w, refund, payment } = await ready();
    refund().status = status;
    const response = await post(w, 'refund-paid', w.tokens.admin, { refundId: refund().id, note: 'Pix feito em 15/12' });
    expect([response.status, (await body(response)).error]).toEqual([409, 'wrong_step']);
    expect(w.payments.payments.find((p) => p.id === payment.id)!.status).toBe('APPROVED');
  });

  it('two administrators marking it at the same moment: one refund, one set of notices', async () => {
    const { w, refund } = await ready();
    const [a, b] = await Promise.all([
      post(w, 'refund-paid', w.tokens.admin, { refundId: refund().id, note: 'Pix feito em 15/12' }),
      post(w, 'refund-paid', w.tokens.platform, { refundId: refund().id, note: 'Pix feito em 15/12' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(subjectsTo(w, 'maria@ufcg.edu.br').filter((s) => s.includes('pago por Pix'))).toHaveLength(1);
  });

  it('when the payment cannot be written, the refund goes back to where it was, with its key, to be marked again', async () => {
    const { w, refund, payment } = await ready();
    w.payments.failNextUpdate = true;
    const response = await post(w, 'refund-paid', w.tokens.admin, { refundId: refund().id, note: 'Pix feito em 15/12' });
    expect([response.status, (await body(response)).error]).toEqual([502, 'payment_update_failed']);
    expect(refund()).toMatchObject({ status: 'KEY_RECEIVED', pixKey: 'CPF:52998224725', doneAt: null, doneBy: null, doneNote: null });
    expect(w.payments.payments.find((p) => p.id === payment.id)!.status).toBe('APPROVED');
    expect(w.mails().join('\n')).not.toContain('pago por Pix');
    // The second try works.
    expect((await post(w, 'refund-paid', w.tokens.admin, { refundId: refund().id, note: 'Pix feito em 15/12' })).status).toBe(200);
    expect(refund()).toMatchObject({ status: 'DONE', pixKey: null });
  });
});

describe('cancelling a refund', () => {
  it('from a refusal: nothing moved, the registration stays paid, and the person is not written to', async () => {
    const w = setup({ mercadoPago: [refusal('cannot_refund_order')] });
    const { registration, payment } = w.paid();
    await start(w, registration.id);
    const response = await post(w, 'refund-cancel', w.tokens.admin, { refundId: w.refunds.rows[0]!.id, reason: 'pedido feito por engano' });
    expect(response.status).toBe(200);
    expect((await body(response)).refund).toMatchObject({ status: 'CANCELLED', cancelledBy: 'Najara Escarião', cancelReason: 'pedido feito por engano' });
    expect(w.payments.payments.find((p) => p.id === payment.id)!.status).toBe('APPROVED');
    expect(subjectsTo(w, 'maria@ufcg.edu.br')).toEqual([]);
    expect(subjectsTo(w, ADMIN.email).at(-1)).toBe('Reembolso cancelado: Maria Clara de Souza');
    expect(textsTo(w, ADMIN.email).at(-1)).toContain('Motivo: pedido feito por engano');
    expect(w.store.audits.at(-1)).toMatchObject({ action: 'refund.cancel', meta: { reason: 'pedido feito por engano', status: 'CANCELLED' } });
    const listed = (await (await handleAdmin(call('GET', 'registrations', { token: w.tokens.admin, query: `?eventSlug=${EVENT.slug}` }), 'registrations', w.deps)).json()) as { registrations: Json[] };
    expect(listed.registrations[0]).toMatchObject({ state: 'PAID', refund: null, canRefund: true });
  });

  it.each(['AWAITING_KEY', 'KEY_RECEIVED'] as const)('from %s: the key and the link are erased and the person is told', async (status) => {
    const { w, refund } = await switched();
    if (status === 'KEY_RECEIVED') await keyForm(w, 'POST', refund().keyToken!, { type: 'CPF', key: '52998224725' });
    expect(refund().status).toBe(status);
    const response = await post(w, 'refund-cancel', w.tokens.admin, { refundId: refund().id, reason: 'a pessoa desistiu do reembolso' });
    expect(response.status).toBe(200);
    expect(refund()).toMatchObject({ status: 'CANCELLED', pixKey: null, keyToken: null });
    expect(subjectsTo(w, 'maria@ufcg.edu.br').at(-1)).toBe('Reembolso cancelado (II SIEAmB)');
    expect(textsTo(w, 'maria@ufcg.edu.br').at(-1)).toContain('pagamento?p=');
  });

  it.each([{}, { reason: 'não' }])('needs a reason (%j)', async (data) => {
    const w = setup({ mercadoPago: [refusal('cannot_refund_order')] });
    const { registration } = w.paid();
    await start(w, registration.id);
    const response = await post(w, 'refund-cancel', w.tokens.admin, { refundId: w.refunds.rows[0]!.id, ...data });
    expect([response.status, (await body(response)).error]).toEqual([400, 'reason_required']);
    expect(w.refunds.rows[0]!.status).toBe('FAILED');
  });

  it.each(['PROCESSING', 'DONE', 'CANCELLED'] as const)('is not possible from %s', async (status) => {
    const w = setup({ mercadoPago: [refusal('cannot_refund_order')] });
    const { registration } = w.paid();
    await start(w, registration.id);
    w.refunds.rows[0]!.status = status;
    const response = await post(w, 'refund-cancel', w.tokens.admin, { refundId: w.refunds.rows[0]!.id, reason: 'um motivo qualquer' });
    expect([response.status, (await body(response)).error]).toEqual([409, 'wrong_step']);
    expect(w.refunds.rows[0]!.status).toBe(status);
  });
});

// ───────────────────────────── Mercado Pago speaks first ─────────────────────────────

describe('a refund seen at Mercado Pago', () => {
  it('made outside the panel: recorded as done, the person and the organisers are told', async () => {
    const w = setup();
    const { payment, registration } = w.paid('pix');
    const notify = withRefundWatch(w.refundDeps);
    await applyOrderToPayment(payment, refundedOrder(), w.payments, NOW, notify);
    expect(w.refunds.rows).toHaveLength(1);
    expect(w.refunds.rows[0]).toMatchObject({ preRegistrationId: registration.id, paymentId: payment.id, route: 'MERCADO_PAGO', status: 'DONE', requestedBy: null, reason: SEEN_AT_MERCADO_PAGO, amountCents: 5000, doneAt: NOW.toISOString() });
    expect(subjectsTo(w, 'maria@ufcg.edu.br')).toEqual(['Pagamento reembolsado (II SIEAmB)']);
    expect(textsTo(w, ADMIN.email)[0]).toContain('diretamente no Mercado Pago, fora do painel');
    expect((await list(w, w.tokens.admin)).data.refunds[0]).toMatchObject({ askedInPanel: false, requestedBy: null, status: 'DONE' });
  });

  it('the same notification again, or the background job after it, records and tells nothing more', async () => {
    const w = setup();
    const { payment } = w.paid();
    const notify = withRefundWatch(w.refundDeps);
    const first = await applyOrderToPayment(payment, refundedOrder(), w.payments, NOW, notify);
    const mails = w.mails().length;
    await applyOrderToPayment(first, refundedOrder(), w.payments, NOW, notify);
    await settleAtMercadoPago(first, w.refundDeps);
    // Two readers of the same order at the same moment.
    await Promise.all([settleAtMercadoPago(first, w.refundDeps), settleAtMercadoPago(first, w.refundDeps)]);
    expect(w.refunds.rows).toHaveLength(1);
    expect(w.mails()).toHaveLength(mails);
  });

  it('the payment e-mails still go first, and a failure here never breaks the notification', async () => {
    const w = setup();
    const { payment } = w.paid();
    const seen: string[] = [];
    const notify = withRefundWatch(w.refundDeps, async (p, previous) => void seen.push(`${previous}>${p.status}`));
    w.refunds.insertRefund = async () => {
      throw new Error('refunds_store_failed: 500');
    };
    await expect(applyOrderToPayment(payment, refundedOrder(), w.payments, NOW, notify)).resolves.toMatchObject({ status: 'REFUNDED' });
    expect(seen).toEqual(['APPROVED>REFUNDED']);
    expect(w.logs.map((l) => l.event)).toContain('refund_settle_failed');
  });

  it('does nothing for a payment that is not refunded', async () => {
    const w = setup();
    const { payment } = w.paid();
    await applyOrderToPayment(payment, order(), w.payments, NOW, withRefundWatch(w.refundDeps));
    expect(w.refunds.rows).toEqual([]);
    expect(w.mails()).toEqual([]);
  });

  it('while a Pix key was waiting: the refund closes as Mercado Pago\'s and the key is erased', async () => {
    const { w, refund, payment } = await switched();
    await keyForm(w, 'POST', refund().keyToken!, { type: 'CPF', key: '52998224725' });
    const current = (await w.payments.findPaymentById(payment.id))!;
    await applyOrderToPayment(current, refundedOrder(), w.payments, NOW, withRefundWatch(w.refundDeps));
    expect(refund()).toMatchObject({ status: 'DONE', route: 'MERCADO_PAGO', pixKey: null, keyToken: null, doneBy: null });
    // Nobody can mark a Pix as paid on top of it.
    const late = await post(w, 'refund-paid', w.tokens.admin, { refundId: refund().id, note: 'Pix feito em 15/12' });
    expect([late.status, (await body(late)).error]).toEqual([409, 'wrong_step']);
  });

  it('closes a refund that was refused before', async () => {
    const w = setup({ mercadoPago: [refusal('cannot_refund_order')] });
    const { registration, payment } = w.paid();
    await start(w, registration.id);
    const current = (await w.payments.findPaymentById(payment.id))!;
    await applyOrderToPayment(current, refundedOrder(), w.payments, NOW, withRefundWatch(w.refundDeps));
    expect(w.refunds.rows[0]).toMatchObject({ status: 'DONE', mpError: null, requestedBy: ADMIN.id });
    expect(textsTo(w, ADMIN.email).at(-1)).toContain('O Mercado Pago confirmou o reembolso');
  });
});

// ───────────────────────────── Background job ─────────────────────────────

describe('the background job', () => {
  const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

  it('looks again at refunds without confirmation, after ten minutes, and closes the ones that went through', async () => {
    const w = setup({ mercadoPago: [new Error('timeout'), answer(refundedOrder())] });
    const { registration, payment } = w.paid();
    await start(w, registration.id);
    expect(await sweepRefunds(w.refundDeps, later(9))).toEqual({ checked: 0, done: 0, erased: 0 });
    expect(w.fetchMock).toHaveBeenCalledTimes(1);
    w.clock.now = later(11);
    expect(await sweepRefunds(w.refundDeps, later(11))).toEqual({ checked: 1, done: 1, erased: 0 });
    expect(w.refunds.rows[0]!.status).toBe('DONE');
    expect(w.payments.payments.find((p) => p.id === payment.id)!.status).toBe('REFUNDED');
    expect(subjectsTo(w, 'maria@ufcg.edu.br')).toEqual(['Pagamento reembolsado (II SIEAmB)']);
    expect(await sweepRefunds(w.refundDeps, later(30))).toEqual({ checked: 0, done: 0, erased: 0 });
  });

  it('leaves a refund that is still not confirmed for the next round, without asking for the refund again', async () => {
    const w = setup({ mercadoPago: [new Error('timeout'), answer(order())] });
    const { registration } = w.paid();
    await start(w, registration.id);
    expect(await sweepRefunds(w.refundDeps, later(11))).toEqual({ checked: 1, done: 0, erased: 0 });
    expect(w.refunds.rows[0]).toMatchObject({ status: 'PROCESSING', updatedAt: later(11).toISOString() });
    expect(await sweepRefunds(w.refundDeps, later(15))).toEqual({ checked: 0, done: 0, erased: 0 });
    expect(await sweepRefunds(w.refundDeps, later(22))).toEqual({ checked: 1, done: 0, erased: 0 });
    // It only ever reads the order: one refund request in all.
    expect(calls(w).filter((c) => c.startsWith('POST'))).toHaveLength(1);
  });

  it('goes on when Mercado Pago fails for one of them', async () => {
    const w = setup({ mercadoPago: [new Error('timeout'), new Error('timeout'), new Error('still down'), answer(refundedOrder())] });
    const a = w.paid('card', { fullName: 'Ana Lima', email: 'ana@ufcg.edu.br' });
    const b = w.paid('card', { fullName: 'Bia Lima', email: 'bia@ufcg.edu.br', payment: { mpOrderId: 'ORDTST01M6PCN643FNC0HP9DMKKVM8XS' } });
    await start(w, a.registration.id);
    await start(w, b.registration.id);
    expect(await sweepRefunds(w.refundDeps, later(11))).toEqual({ checked: 2, done: 1, erased: 0 });
    expect(w.refunds.rows.map((r) => r.status)).toEqual(['PROCESSING', 'DONE']);
    expect(w.logs.map((l) => l.event)).toContain('refund_recheck_failed');
  });

  it('never touches refunds that are refused, waiting for a key, or over', async () => {
    const { w } = await switched();
    const calledBefore = w.fetchMock.mock.calls.length;
    expect(await sweepRefunds(w.refundDeps, later(600))).toEqual({ checked: 0, done: 0, erased: 0 });
    expect(w.fetchMock).toHaveBeenCalledTimes(calledBefore);
  });

  it('erases a Pix key left on a refund that is over', async () => {
    const { w, refund } = await switched();
    await keyForm(w, 'POST', refund().keyToken!, { type: 'CPF', key: '52998224725' });
    // As if the write that erases it had failed after the refund was marked as paid.
    Object.assign(refund(), { status: 'DONE' });
    expect(await sweepRefunds(w.refundDeps, later(1))).toEqual({ checked: 0, done: 0, erased: 1 });
    expect(refund()).toMatchObject({ pixKey: null, keyToken: null });
  });

  it('without Mercado Pago set up it only cleans', async () => {
    const w = setup({ accessToken: null });
    expect(await sweepRefunds(w.refundDeps, later(60))).toEqual({ checked: 0, done: 0, erased: 0 });
    expect(w.fetchMock).not.toHaveBeenCalled();
  });
});

// ───────────────────────────── Notices that fail ─────────────────────────────

describe('when a notice cannot be recorded', () => {
  it('the refund still stands, and the failure is logged without personal data', async () => {
    const w = setup({ mercadoPago: [answer(refundedOrder(), 201)] });
    const { registration, payment } = w.paid();
    w.outbox.enqueueOutbox = async () => {
      throw new Error('outbox down');
    };
    w.outbox.enqueueOutboxBulk = async () => {
      throw new Error('outbox down');
    };
    // And the list of who to tell cannot be read either.
    w.refunds.listStaff = async () => {
      throw new Error('refunds_store_failed: 500');
    };
    const response = await start(w, registration.id);
    expect(response.status).toBe(201);
    expect((await body(response)).refund).toMatchObject({ status: 'DONE' });
    expect(w.payments.payments.find((p) => p.id === payment.id)!.status).toBe('REFUNDED');
    expect(w.logs.map((l) => l.event)).toEqual(expect.arrayContaining(['outbox_enqueue_failed', 'refund_staff_notice_failed']));
    expect(JSON.stringify(w.logs)).not.toMatch(/maria|Maria|ufcg/);
  });
});
