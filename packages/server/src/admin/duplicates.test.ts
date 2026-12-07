import { describe, expect, it } from 'vitest';
import { distance, findPairs, normaliseName, orderKeys, reasonsFor, type Candidate } from './duplicates';

const person = (key: string, over: Partial<Candidate> = {}): Candidate => ({
  key,
  kind: key.startsWith('user:') ? 'user' : 'registration',
  fullName: 'Ana Reis',
  // Far enough from each other that no two of these are "a few characters apart".
  emails: [`${key.replace(':', '-')}-${'xyz'.repeat((key.charCodeAt(key.length - 1) % 5) + 1)}@example.org`],
  cpf: null,
  passport: null,
  country: null,
  ...over,
});

describe('possible duplicates (#370)', () => {
  it('reads a name without case, accents, punctuation or extra spaces', () => {
    expect(normaliseName('  João  da SILVA-Júnior ')).toBe('joao da silva junior');
    expect(normaliseName("D'Ávila, José")).toBe('d avila jose');
  });

  it.each([
    ['ana@ufrn.br', 'ana@ufrn.br', 0],
    ['ana.reis@gmail.com', 'ana.ries@gmail.com', 2],
    ['ana.reis@gmail.com', 'ana.reis@gmial.com', 2],
    ['ana.reis@gmail.com', 'ana.reis@gmail.co', 1],
    ['ana.reis@gmail.com', 'bia.lima@gmail.com', 3],
    ['a@x.org', 'abcdefgh@x.org', 3],
  ])('counts the changes between %s and %s, up to one more than asked', (a, b, expected) => {
    expect(distance(a, b, 2)).toBe(expected);
    expect(distance(b, a, 2)).toBe(expected);
  });

  it('pairs by CPF, and by passport with its country or with a country that was never asked', () => {
    const cpf = { cpf: '52998224725' };
    expect(reasonsFor(person('user:a', { fullName: 'A B', ...cpf }), person('registration:b', { fullName: 'C D', ...cpf }))).toEqual(['document']);
    const pt = { passport: 'AB123456', country: 'PT' };
    expect(reasonsFor(person('user:a', { fullName: 'A B', ...pt }), person('registration:b', { fullName: 'C D', ...pt }))).toEqual(['document']);
    expect(reasonsFor(person('user:a', { fullName: 'A B', ...pt }), person('registration:b', { fullName: 'C D', passport: 'AB123456', country: 'BR' }))).toEqual(['document']);
    expect(reasonsFor(person('user:a', { fullName: 'A B', ...pt }), person('registration:b', { fullName: 'C D', passport: 'AB123456', country: 'ES' }))).toEqual([]);
    // No document on either side is not "the same document".
    expect(reasonsFor(person('user:a', { fullName: 'A B' }), person('user:b', { fullName: 'C D' }))).toEqual([]);
  });

  it('pairs by the whole name, never by a first name alone', () => {
    expect(reasonsFor(person('user:a', { fullName: 'Ana  REIS' }), person('user:b', { fullName: 'ána reis' }))).toEqual(['name']);
    expect(reasonsFor(person('user:a', { fullName: 'Ana' }), person('user:b', { fullName: 'ana' }))).toEqual([]);
    expect(reasonsFor(person('user:a', { fullName: 'Ana Reis' }), person('user:b', { fullName: 'Ana Reis Lima' }))).toEqual([]);
  });

  it('pairs by addresses a few characters apart, among all of an account\'s addresses, and not by short ones', () => {
    const a = person('user:a', { fullName: 'A B', emails: ['outra@x.org', 'ana.reis@gmail.com'] });
    expect(reasonsFor(a, person('registration:b', { fullName: 'C D', emails: ['ana.ries@gmail.com'] }))).toEqual(['email']);
    expect(reasonsFor(a, person('registration:b', { fullName: 'C D', emails: ['ana.lima@gmail.com'] }))).toEqual([]);
    expect(reasonsFor(person('user:a', { fullName: 'A B', emails: ['a@x.org'] }), person('user:b', { fullName: 'C D', emails: ['b@x.org'] }))).toEqual([]);
  });

  it('gives every reason that applies', () => {
    const a = person('user:a', { cpf: '52998224725', emails: ['ana.reis@gmail.com'] });
    const b = person('registration:b', { cpf: '52998224725', emails: ['ana.reis@gmial.com'] });
    expect(reasonsFor(a, b)).toEqual(['document', 'name', 'email']);
  });

  it('a registration under an address of the account is not a duplicate: it joins by itself', () => {
    const a = person('user:a', { cpf: '52998224725', emails: ['ana@gmail.com', 'ana@ufrn.br'] });
    expect(reasonsFor(a, person('registration:b', { cpf: '52998224725', emails: ['ana@ufrn.br'] }))).toEqual([]);
  });

  it('lists pairs with an account on a side, in a stable order, without the dismissed ones', () => {
    const people = [person('user:b'), person('registration:r1'), person('registration:r2'), person('user:a'), person('user:c', { fullName: 'Outra Pessoa' })];
    expect(findPairs(people, new Set())).toEqual([
      { first: 'registration:r1', second: 'user:b', reasons: ['name'] },
      { first: 'registration:r2', second: 'user:b', reasons: ['name'] },
      { first: 'user:a', second: 'user:b', reasons: ['name'] },
      { first: 'registration:r1', second: 'user:a', reasons: ['name'] },
      { first: 'registration:r2', second: 'user:a', reasons: ['name'] },
    ]);
    const dismissed = new Set([orderKeys('user:b', 'user:a').join('|'), 'registration:r1|user:a']);
    expect(findPairs(people, dismissed).map((p) => `${p.first}|${p.second}`)).toEqual(['registration:r1|user:b', 'registration:r2|user:b', 'registration:r2|user:a']);
  });
});
