import { describe, expect, it } from 'vitest';
import { MercadoPagoError, orderSnapshot, paidWith, refundOrder } from './mercadoPago';
import { ORDER_ID, TOKEN, answer, mercadoPago, order } from './testing';

const refund = (fetchMock: ReturnType<typeof mercadoPago>, key = 'refund-abc-0', orderId = ORDER_ID) =>
  refundOrder(orderId, TOKEN, key, fetchMock as unknown as typeof fetch);
const caught = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as MercadoPagoError;
  }
  throw new Error('expected a failure');
};

describe('refundOrder', () => {
  it('asks Mercado Pago for the whole amount back: a POST with no body, the token and the idempotency key', async () => {
    const fetchMock = mercadoPago(answer(order({ status: 'refunded', status_detail: 'refunded' }), 201));
    const refunded = await refund(fetchMock);
    expect(refunded).toMatchObject({ id: ORDER_ID, status: 'refunded' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`https://api.mercadopago.com/v1/orders/${ORDER_ID}/refund`);
    expect(init).toEqual({ method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'application/json', 'X-Idempotency-Key': 'refund-abc-0' } });
  });

  it.each([
    [{ errors: [{ code: 'order_already_refunded', message: 'x' }] }, 409, 'order_already_refunded'],
    [{ errors: [{ code: 'cannot_refund_order' }] }, 409, 'cannot_refund_order'],
    [{ code: 'invalid_credentials', message: 'x' }, 401, 'invalid_credentials'],
    [{ error: 'forbidden' }, 403, 'forbidden'],
    [{ errors: [] }, 400, null],
    [{ errors: [{ code: 42 }] }, 400, null],
    [{}, 500, null],
  ])('a refusal %j is thrown with the status and the code of Mercado Pago', async (answerBody, status, code) => {
    const error = await caught(refund(mercadoPago(answer(answerBody, status))));
    expect(error).toBeInstanceOf(MercadoPagoError);
    expect([error.status, error.message, error.code]).toEqual([status, 'order_refund_failed', code]);
  });

  it('a refusal that is not JSON has no code', async () => {
    const error = await caught(refund(mercadoPago(new Response('<html>Bad gateway</html>', { status: 502 }))));
    expect([error.status, error.code]).toEqual([502, null]);
  });

  it('a network failure is passed on as it is: nobody knows whether the refund happened', async () => {
    await expect(refund(mercadoPago(new Error('socket hang up')))).rejects.toThrow('socket hang up');
  });

  it.each(['', 'not-an-order', '../v1/payments/1', `${ORDER_ID}/../x`])('never calls Mercado Pago for an order id like %j', async (orderId) => {
    const fetchMock = mercadoPago();
    const error = await caught(refund(fetchMock, 'k', orderId));
    expect([error.status, error.message]).toEqual([400, 'invalid_order_id']);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('paidWith', () => {
  it.each([
    ['credit_card', 'card'],
    ['debit_card', 'card'],
    ['prepaid_card', 'card'],
    ['bank_transfer', 'pix'],
    ['ticket', 'boleto'],
    ['account_money', 'account'],
    ['crypto_transfer', 'other'],
    ['', 'other'],
    [null, 'other'],
    [undefined, 'other'],
  ])('%s is %s', (type, how) => {
    expect(paidWith(type)).toBe(how);
  });
});

describe('orderSnapshot', () => {
  it('keeps the refunds of the order, and nothing about who paid', () => {
    const snapshot = orderSnapshot(
      order({
        status: 'refunded',
        transactions: {
          payments: [{ id: 'PAY01', status: 'refunded', payment_method: { id: 'pix', type: 'bank_transfer' } }],
          refunds: [{ id: 'REF01', transaction_id: 'PAY01', amount: '50.00', status: 'processed', ...({ e2e_id: 'E123', payer: { email: 'x@example.com' } } as object) }],
        },
      }),
    );
    expect(snapshot.refunds).toEqual([{ id: 'REF01', status: 'processed', amount: '50.00' }]);
    expect((snapshot.payments as { type: string }[])[0]!.type).toBe('bank_transfer');
    expect(JSON.stringify(snapshot)).not.toMatch(/example\.com|E123/);
  });

  it('an order with no refunds has an empty list', () => {
    expect(orderSnapshot(order()).refunds).toEqual([]);
  });
});
