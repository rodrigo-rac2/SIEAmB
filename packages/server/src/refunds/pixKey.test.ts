import { describe, expect, it } from 'vitest';
import { parsePixKey, readPixKey, storePixKey } from './pixKey';

describe('readPixKey', () => {
  it.each([
    ['CPF', '529.982.247-25', '52998224725'],
    ['CPF', ' 52998224725 ', '52998224725'],
    ['EMAIL', ' Maria.Clara@UFCG.edu.br ', 'maria.clara@ufcg.edu.br'],
    ['PHONE', '(83) 98114-8861', '+5583981148861'],
    ['PHONE', '+55 83 98114-8861', '+5583981148861'],
    ['PHONE', '5583981148861', '+5583981148861'],
    ['PHONE', '83 3310-1000', '+558333101000'],
    ['RANDOM', '123E4567-E89B-12D3-A456-426614174000', '123e4567-e89b-12d3-a456-426614174000'],
  ])('reads a %s key typed as %s', (type, typed, value) => {
    expect(readPixKey(type, typed)).toEqual({ type, value });
  });

  it.each([
    ['CPF', '111.111.111-11'],
    ['CPF', '529.982.247-26'],
    ['CPF', '5299822472'],
    ['CPF', 'maria@ufcg.edu.br'],
    ['EMAIL', 'maria@ufcg'],
    ['EMAIL', 'maria ufcg.edu.br'],
    ['EMAIL', `${'a'.repeat(70)}@ufcg.edu.br`],
    ['PHONE', '98114-8861'],
    ['PHONE', '+1 202 555 0100'],
    ['PHONE', '(03) 98114-8861'],
    ['PHONE', '839811488610'],
    ['RANDOM', '123e4567-e89b-12d3-a456'],
    ['RANDOM', 'not-a-key'],
    ['CNPJ', '11222333000181'],
    ['', '52998224725'],
    ['CPF', ''],
    ['CPF', '   '],
    ['EMAIL', 'x'.repeat(101)],
  ])('refuses a %s key typed as %s', (type, typed) => {
    expect(readPixKey(type, typed)).toBeNull();
  });

  it('refuses anything that is not text', () => {
    expect(readPixKey('CPF', 52998224725)).toBeNull();
    expect(readPixKey('CPF', null)).toBeNull();
    expect(readPixKey(undefined, undefined)).toBeNull();
    expect(readPixKey(['CPF'], '52998224725')).toBeNull();
  });

  it('never guesses the type: eleven digits are a CPF or a phone, as said', () => {
    expect(readPixKey('PHONE', '83981148861')).toEqual({ type: 'PHONE', value: '+5583981148861' });
    expect(readPixKey('CPF', '83981148861')).toBeNull();
  });
});

describe('the stored form', () => {
  it('goes to one column and comes back the same', () => {
    for (const key of [readPixKey('CPF', '52998224725')!, readPixKey('EMAIL', 'a:b@ufcg.edu.br')!, readPixKey('PHONE', '83981148861')!]) {
      expect(parsePixKey(storePixKey(key))).toEqual(key);
    }
  });
  it('reads nothing from an empty or unknown value', () => {
    expect(parsePixKey(null)).toBeNull();
    expect(parsePixKey('')).toBeNull();
    expect(parsePixKey('52998224725')).toBeNull();
    expect(parsePixKey('CNPJ:1')).toBeNull();
  });
});
