import { createHash, randomBytes } from 'node:crypto';

/** How long the link that confirms a second address is valid (#422). */
export const EMAIL_CONFIRM_TTL_MS = 24 * 3600 * 1000;

export const emailConfirmHash = (token: string): string => createHash('sha256').update(token).digest('hex');

/** A new token for the link, and the hash that is kept in its place. */
export function newEmailConfirmToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: emailConfirmHash(token) };
}

/** Where the link goes: the page that confirms the address, with or without a session. */
export const emailConfirmUrl = (siteUrl: string, eventSlug: string, token: string): string =>
  `${siteUrl.replace(/\/+$/, '')}/${encodeURIComponent(eventSlug)}/conta/confirmar-email?t=${encodeURIComponent(token)}`;
