import { RestClient } from '../core/rest';
import { SupabaseOutbox } from '../core/supabaseOutbox';
import type { Log } from '../payments/http';
import type { Mailer } from '../payments/notifications';
import type { PaymentStore } from '../payments/store';
import type { RefundDeps } from './flow';
import { SupabaseRefundStore } from './supabaseStore';

type Env = Record<string, string | undefined>;

/**
 * What refunds need (ADR-013); undefined where they are not switched on (`REFUNDS_ENABLED`)
 * or the database is not set up. The same pieces serve the panel, the webhook and the
 * background job, so each of them passes what it already has.
 */
export function refundsRuntime(
  env: Env,
  parts: { payments: PaymentStore; mailer?: Mailer; siteUrl: string; log: Log; fetch?: typeof fetch },
): RefundDeps | undefined {
  if (env.REFUNDS_ENABLED !== 'true') return undefined;
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return undefined;
  const rest = new RestClient(url, key);
  return {
    refunds: new SupabaseRefundStore(rest),
    payments: parts.payments,
    outbox: new SupabaseOutbox(rest),
    mailer: parts.mailer,
    siteUrl: parts.siteUrl,
    accessToken: env.MP_ACCESS_TOKEN || undefined,
    fetch: parts.fetch ?? fetch,
    now: () => new Date(),
    log: parts.log,
  };
}
