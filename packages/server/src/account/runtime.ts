import { RestClient } from '../core/rest';
import { SupabaseOutbox } from '../core/supabaseOutbox';
import type { Log } from '../payments/http';
import { createSmtpMailer, smtpSettings } from '../payments/mailer';
import { siteOrigin } from '../payments/runtime';
import { SupabaseAuthGateway } from './auth';
import { sha256, type AccountDeps } from './handlers';
import { SupabaseAccountStore } from './supabaseStore';

type Env = Record<string, string | undefined>;

/**
 * What the account entry point needs, read from the environment in one place.
 * Null when accounts are off or the database is not configured for this deployment.
 */
export function accountRuntime(env: Env = process.env): AccountDeps | null {
  // Accounts are switched on per deployment, like the frontend's VITE_ACCOUNTS_ENABLED:
  // production answers 503 until the feature is released there.
  if (env.ACCOUNTS_ENABLED !== 'true') return null;
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  const log: Log = (event, data) => console.log(JSON.stringify({ event, ...data }));
  const settings = smtpSettings(env);
  return {
    store: new SupabaseAccountStore(url, key),
    auth: new SupabaseAuthGateway(url, key),
    mailer: settings ? createSmtpMailer(settings) : undefined,
    // Account e-mails are recorded before they are sent, like every other e-mail (#388).
    outbox: new SupabaseOutbox(new RestClient(url, key)),
    siteUrl: siteOrigin(env),
    log,
    now: () => new Date(),
    // Derived from a secret the deployment already has; never the secret itself.
    pepper: sha256(`rate-limit:${key}`),
  };
}
