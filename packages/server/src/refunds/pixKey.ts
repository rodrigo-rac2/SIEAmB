import { isValidCpf } from '../core/document';

/** The kinds of Pix key a person can give. */
export const PIX_KEY_TYPES = ['CPF', 'EMAIL', 'PHONE', 'RANDOM'] as const;
export type PixKeyType = (typeof PIX_KEY_TYPES)[number];

export interface PixKey {
  type: PixKeyType;
  /** In one shape per type: digits for a CPF, lower case for an e-mail, +55… for a phone. */
  value: string;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const RANDOM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Reads a Pix key as typed and puts it in one shape, or says it is not one. The type is
 * asked on the form: eleven digits can be a CPF or a phone, and guessing would pay the wrong person.
 */
export function readPixKey(type: unknown, raw: unknown): PixKey | null {
  if (typeof raw !== 'string' || !PIX_KEY_TYPES.includes(type as PixKeyType)) return null;
  const typed = raw.trim();
  if (!typed || typed.length > 100) return null;
  switch (type as PixKeyType) {
    case 'CPF': {
      const digits = typed.replace(/[.\-\s]/g, '');
      return /^\d{11}$/.test(digits) && isValidCpf(digits) ? { type: 'CPF', value: digits } : null;
    }
    case 'EMAIL': {
      const email = typed.toLowerCase();
      return email.length <= 77 && EMAIL.test(email) ? { type: 'EMAIL', value: email } : null;
    }
    case 'PHONE': {
      // A Brazilian mobile or landline with its area code, with or without +55.
      let digits = typed.replace(/[()\-\s.]/g, '');
      if (digits.startsWith('+55')) digits = digits.slice(3);
      else if (digits.startsWith('+')) return null;
      else if (digits.length > 11 && digits.startsWith('55')) digits = digits.slice(2);
      return /^[1-9]\d{9,10}$/.test(digits) ? { type: 'PHONE', value: `+55${digits}` } : null;
    }
    case 'RANDOM': {
      const key = typed.toLowerCase();
      return RANDOM.test(key) ? { type: 'RANDOM', value: key } : null;
    }
  }
}

/** How a key is kept in one column: `<TYPE>:<value>`. */
export const storePixKey = (key: PixKey): string => `${key.type}:${key.value}`;

export function parsePixKey(stored: string | null): PixKey | null {
  if (!stored) return null;
  const at = stored.indexOf(':');
  const type = stored.slice(0, at);
  return at > 0 && PIX_KEY_TYPES.includes(type as PixKeyType) ? { type: type as PixKeyType, value: stored.slice(at + 1) } : null;
}
