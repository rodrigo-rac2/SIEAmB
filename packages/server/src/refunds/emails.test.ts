import { describe, expect, it } from 'vitest';
import {
  refusalText,
  renderPersonRefundEmail,
  renderStaffRefundEmail,
  type PersonRefundKind,
  type StaffRefundKind,
} from './emails';

const person = {
  firstName: 'Maria',
  eventName: 'II SIEAmB',
  amount: 'R$ 70,00',
  paidWith: 'card' as const,
  statusUrl: 'https://sieamb.org/2027/inscricoes/pagamento?p=abc',
  keyUrl: 'https://sieamb.org/2027/reembolso/chave?t=tok',
};
const PERSON_KINDS: PersonRefundKind[] = ['done', 'keyRequest', 'keyReceived', 'paid', 'cancelled'];
const LOCALES = ['pt-BR', 'en', 'es', 'zh-CN'];

describe('e-mails to the person', () => {
  it.each(LOCALES.flatMap((locale) => PERSON_KINDS.map((kind) => [locale, kind] as const)))('%s %s is complete', (locale, kind) => {
    const mail = renderPersonRefundEmail(kind, locale, person);
    expect(mail.subject).toContain('II SIEAmB');
    expect(mail.subject).not.toMatch(/undefined|\[object/);
    for (const part of [mail.text, mail.html]) {
      expect(part).not.toMatch(/undefined|\[object|\bnull\b/);
      expect(part).toContain('Maria');
      // Every one of them says how much, except the one that only confirms the key arrived... which says it too.
      expect(part).toMatch(/R\$\s?70,00/);
    }
    const link = kind === 'keyRequest' || kind === 'keyReceived' ? person.keyUrl : person.statusUrl;
    expect(mail.text).toContain(link);
    expect(mail.text).not.toContain(kind === 'keyRequest' || kind === 'keyReceived' ? person.statusUrl : person.keyUrl);
  });

  it('the four languages are four different texts', () => {
    for (const kind of PERSON_KINDS) {
      // The texts, not the subjects: "Reembolso cancelado" is spelt the same in Portuguese and Spanish.
      const texts = new Set(LOCALES.map((locale) => renderPersonRefundEmail(kind, locale, person).text));
      expect(texts.size).toBe(4);
    }
  });

  it('an unknown language gets Portuguese', () => {
    expect(renderPersonRefundEmail('done', 'fr', person).subject).toBe(renderPersonRefundEmail('done', 'pt-BR', person).subject);
  });

  it('says where the money goes, by how it was paid', () => {
    const text = (paidWith: 'card' | 'pix' | 'boleto' | 'account' | 'other') => renderPersonRefundEmail('done', 'pt-BR', { ...person, paidWith }).text;
    expect(text('card')).toContain('fatura do cartão');
    expect(text('pix')).toContain('conta de onde o Pix foi enviado');
    expect(text('boleto')).toContain('sua conta do Mercado Pago');
    expect(text('account')).toContain('conta do Mercado Pago usada no pagamento');
    expect(text('other')).toContain('mesmo meio usado no pagamento');
    expect(text('pix')).not.toContain('fatura');
    for (const how of ['card', 'pix', 'boleto'] as const) expect(text(how)).toContain('sua inscrição nesta edição foi cancelada');
  });

  it('the cancelled refund says nothing was returned', () => {
    expect(renderPersonRefundEmail('cancelled', 'pt-BR', person).text).toContain('Nenhum valor foi devolvido');
    expect(renderPersonRefundEmail('cancelled', 'en', person).text).toContain('No amount was returned');
  });

  it('a name with markup cannot break the page', () => {
    const mail = renderPersonRefundEmail('done', 'pt-BR', { ...person, firstName: '<b>Maria</b>', eventName: 'II <i>SIEAmB</i>' });
    expect(mail.html).not.toContain('<b>Maria</b>');
    expect(mail.html).not.toContain('<i>SIEAmB</i>');
  });
});

const staff = {
  firstName: 'Najara',
  eventName: 'II SIEAmB',
  personName: 'Maria Clara de Souza',
  amount: 'R$ 70,00',
  paidWith: 'card' as const,
  byName: 'Rodrigo Dono',
  panelUrl: 'https://sieamb.org/2027/painel/reembolsos',
};
const STAFF_KINDS: StaffRefundKind[] = ['started', 'noAnswer', 'done', 'failed', 'keyRequested', 'keyReceived', 'paid', 'cancelled'];

describe('e-mails to the organisers', () => {
  it.each(STAFF_KINDS)('%s names the person, the amount and the next step', (kind) => {
    const mail = renderStaffRefundEmail(kind, { ...staff, refusal: { text: refusalText('cannot_refund_order'), code: 'cannot_refund_order' }, reason: 'pedido feito por engano' });
    expect(mail.subject).toContain('Maria Clara de Souza');
    for (const part of [mail.text, mail.html]) {
      expect(part).not.toMatch(/undefined|\[object|\bnull\b/);
      expect(part).toMatch(/R\$\s?70,00/);
      expect(part).toContain('Próximo passo');
    }
    expect(mail.text).toContain(staff.panelUrl);
    expect(mail.text).toContain('Najara');
  });

  it('the eight steps are eight different subjects', () => {
    expect(new Set(STAFF_KINDS.map((kind) => renderStaffRefundEmail(kind, staff).subject)).size).toBe(8);
  });

  it('a refusal says why, with the code of Mercado Pago', () => {
    const mail = renderStaffRefundEmail('failed', { ...staff, refusal: { text: refusalText('cannot_refund_order'), code: 'cannot_refund_order' } });
    expect(mail.text).toContain('saldo insuficiente');
    expect(mail.text).toContain('código cannot_refund_order');
    expect(mail.text).toContain('a inscrição continua paga');
    expect(mail.text).toContain('tentar de novo, devolver por Pix ou cancelar');
  });

  it('a refusal with no detail still reads as a sentence', () => {
    const mail = renderStaffRefundEmail('failed', staff);
    expect(mail.text).toContain('o Mercado Pago não detalhou o motivo (código desconhecido)');
  });

  it('a refund made at Mercado Pago, outside the panel, says so', () => {
    expect(renderStaffRefundEmail('done', { ...staff, byName: '', seenAtMercadoPago: true }).text).toContain('diretamente no Mercado Pago, fora do painel');
    expect(renderStaffRefundEmail('done', staff).text).toContain('O Mercado Pago confirmou o reembolso');
  });

  it('the key that arrived says who gave it and tells to check the name before paying', () => {
    const typed = renderStaffRefundEmail('keyReceived', staff).text;
    expect(typed).toContain('Rodrigo Dono registrou a chave Pix de Maria Clara de Souza');
    const given = renderStaffRefundEmail('keyReceived', { ...staff, byName: '' }).text;
    expect(given).toContain('Maria Clara de Souza informou a chave Pix');
    expect(given).toContain('confira se o nome que o banco exibe é o de Maria Clara de Souza');
    expect(given).toContain('marque o reembolso como pago');
  });

  it('never carries a Pix key: there is no field for one', () => {
    for (const kind of STAFF_KINDS) expect(renderStaffRefundEmail(kind, staff).text).not.toMatch(/\d{11}|@/);
  });
});

describe('refusalText', () => {
  it('explains the codes Mercado Pago documents and says so for the others', () => {
    expect(refusalText('cannot_refund_order')).toContain('180 dias');
    expect(refusalText('order_not_found')).toContain('não encontrou');
    expect(refusalText('invalid_credentials')).toContain('credenciais');
    expect(refusalText('something_new')).toBe('o Mercado Pago não detalhou o motivo');
    expect(refusalText(null)).toBe('o Mercado Pago não detalhou o motivo');
  });
});
