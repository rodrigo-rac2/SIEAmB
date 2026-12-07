/**
 * Possible duplicates (ADR-012, #370): the same person twice in the system, as two accounts
 * or as an account and a registration that was never joined to it. Only a suggestion for an
 * administrator to look at: nothing here is shown to the people themselves.
 */
export type DuplicateReason = 'document' | 'name' | 'email';

export interface Candidate {
  /** `user:<id>` or `registration:<id>`. */
  key: string;
  kind: 'user' | 'registration';
  fullName: string;
  /** Lower case. Every address of an account that counts; the one address of a registration. */
  emails: string[];
  cpf: string | null;
  passport: string | null;
  country: string | null;
}

export interface DuplicatePair {
  first: string;
  second: string;
  reasons: DuplicateReason[];
}

/** A name without case, accents, punctuation or extra spaces. */
export const normaliseName = (name: string): string =>
  name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** How many single-character changes turn one text into the other, counted up to `max + 1`. */
export function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= b.length; j += 1) {
      const value = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      current.push(value);
      if (value < best) best = value;
    }
    if (best > max) return max + 1;
    previous = current;
  }
  return previous[b.length]!;
}

/** Addresses this short differ by two characters too easily to say anything. */
export const EMAIL_MIN = 8;
export const EMAIL_MAX_CHANGES = 2;

/** The two sides of a pair, always in the same order. */
export const orderKeys = (a: string, b: string): [string, string] => (a < b ? [a, b] : [b, a]);
export const KEY = /^(user|registration):[0-9a-zA-Z-]{1,40}$/;

/** Why two entries may be the same person; empty when nothing says so. */
export function reasonsFor(a: Candidate, b: Candidate): DuplicateReason[] {
  // An address they share is not a duplicate: the registration is joined by itself at the next log-in.
  if (a.emails.some((e) => b.emails.includes(e))) return [];
  const reasons: DuplicateReason[] = [];
  const sameCpf = a.cpf !== null && a.cpf === b.cpf;
  // A registration from before the form asked for the passport's country has BR: matched by the number.
  const samePassport = a.passport !== null && a.passport === b.passport && (a.country === b.country || a.country === 'BR' || b.country === 'BR');
  if (sameCpf || samePassport) reasons.push('document');
  const [nameA, nameB] = [normaliseName(a.fullName), normaliseName(b.fullName)];
  // One word is a first name, shared by many.
  if (nameA === nameB && nameA.includes(' ')) reasons.push('name');
  if (a.emails.some((x) => b.emails.some((y) => x.length >= EMAIL_MIN && y.length >= EMAIL_MIN && distance(x, y, EMAIL_MAX_CHANGES) <= EMAIL_MAX_CHANGES))) {
    reasons.push('email');
  }
  return reasons;
}

/**
 * Every pair with a reason, an account on at least one side, and not dismissed. Two
 * registrations without an account are not paired: there is no account to join them to.
 */
export function findPairs(candidates: Candidate[], dismissed: Set<string>): DuplicatePair[] {
  const pairs: DuplicatePair[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    for (let j = i + 1; j < candidates.length; j += 1) {
      const [a, b] = [candidates[i]!, candidates[j]!];
      if (a.kind === 'registration' && b.kind === 'registration') continue;
      const reasons = reasonsFor(a, b);
      if (reasons.length === 0) continue;
      const [first, second] = orderKeys(a.key, b.key);
      if (dismissed.has(`${first}|${second}`)) continue;
      pairs.push({ first, second, reasons });
    }
  }
  return pairs;
}
