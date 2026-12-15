import { authenticate, text } from '../account/handlers';
import type { AuthUser } from '../account/auth';
import { json } from '../payments/http';
import type { AdminDeps } from './handlers';
import type { PanelRole } from './store';

// What every handler of the organisation area starts from: who is asking and their standing
// in the edition. Kept apart from the handlers so other areas of the panel (refunds, ADR-013)
// use the same check.

export interface Context {
  user: AuthUser;
  event: { id: string; slug: string; name: string };
  role: PanelRole;
}

/**
 * The logged-in person and their standing in the edition. Someone with no role
 * gets "not found", the same as for an edition that does not exist.
 */
export async function context(
  request: Request,
  deps: AdminDeps,
  eventSlug: unknown,
  needs: PanelRole = 'ORGANIZER',
): Promise<Context | { response: Response }> {
  const auth = await authenticate(request, deps);
  if ('response' in auth) return auth;
  const slug = text(eventSlug, 40);
  const event = slug ? await deps.store.findEvent(slug) : null;
  const role = event ? await deps.store.roleOf(event.id, auth.user.id) : null;
  if (!event || !role) return { response: json(404, { error: 'not_found' }) };
  if (needs === 'ADMIN' && role !== 'ADMIN') return { response: json(403, { error: 'admin_only' }) };
  return { user: auth.user, event, role };
}

export const slugOf = (request: Request) => new URL(request.url).searchParams.get('eventSlug');

export async function audit(deps: AdminDeps, ctx: Context, action: string, entity: string, entityId: string | null, meta: Record<string, unknown> = {}) {
  try {
    await deps.store.audit({ actorId: ctx.user.id, action, entity, entityId, meta: { ...meta, eventSlug: ctx.event.slug } });
  } catch (error) {
    // The change is done; an audit line that could not be written is logged, loudly.
    deps.log('audit_failed', { action, error: error instanceof Error ? error.message : 'unknown' });
  }
}
