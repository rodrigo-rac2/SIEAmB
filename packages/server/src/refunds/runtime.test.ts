import { describe, expect, it } from 'vitest';
import { adminRuntime } from '../admin/runtime';
import { paymentsRuntime } from '../payments/runtime';
import { FakeStore } from '../payments/testing';
import { refundsRuntime } from './runtime';

const DB = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service-role-key' };
const parts = { payments: new FakeStore(), siteUrl: 'https://sieamb.org', log: () => undefined };

describe('refundsRuntime', () => {
  it.each([
    ['the switch is missing', { ...DB }],
    ['the switch is anything but "true"', { ...DB, REFUNDS_ENABLED: '1' }],
    ['the switch is "false"', { ...DB, REFUNDS_ENABLED: 'false' }],
    ['the database is not set up', { REFUNDS_ENABLED: 'true' }],
    ['the database key is missing', { REFUNDS_ENABLED: 'true', SUPABASE_URL: DB.SUPABASE_URL }],
  ])('is off when %s', (_name, env) => {
    expect(refundsRuntime(env, parts)).toBeUndefined();
  });

  it('is on with the switch and the database; Mercado Pago is optional', () => {
    const without = refundsRuntime({ ...DB, REFUNDS_ENABLED: 'true', MP_ACCESS_TOKEN: '' }, parts);
    expect(without).toBeDefined();
    expect(without!.accessToken).toBeUndefined();
    expect(without!.payments).toBe(parts.payments);
    expect(without!.siteUrl).toBe('https://sieamb.org');
    expect(refundsRuntime({ ...DB, REFUNDS_ENABLED: 'true', MP_ACCESS_TOKEN: 'APP_USR-x' }, parts)!.accessToken).toBe('APP_USR-x');
  });
});

describe('where refunds reach', () => {
  it('the panel has them only with both switches', () => {
    expect(adminRuntime({ ...DB, ACCOUNTS_ENABLED: 'true' })!.refunds).toBeUndefined();
    expect(adminRuntime({ ...DB, ACCOUNTS_ENABLED: 'true', REFUNDS_ENABLED: 'true' })!.refunds).toBeDefined();
    expect(adminRuntime({ ...DB, REFUNDS_ENABLED: 'true' })).toBeNull();
  });

  it('the webhook and the background job have them only with the switch, and keep the payment e-mails either way', () => {
    const off = paymentsRuntime({ ...DB });
    expect(off.refunds).toBeUndefined();
    expect(off.deps.notify).toBeTypeOf('function');
    const on = paymentsRuntime({ ...DB, REFUNDS_ENABLED: 'true' });
    expect(on.refunds).toBeDefined();
    expect(on.deps.notify).toBeTypeOf('function');
    expect(paymentsRuntime({ REFUNDS_ENABLED: 'true' }).refunds).toBeUndefined();
  });
});
