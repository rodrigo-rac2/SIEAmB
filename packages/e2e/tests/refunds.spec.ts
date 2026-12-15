import { expect as baseExpect, test, type Page } from '@playwright/test';
import { EVENT, PASSWORD, SERVICE_KEY, SUPABASE_URL, admin, cleanupAccounts, createAccount, isTestDeployment, randomCpf, unique } from './helpers';

/**
 * Refunds end to end against a real deployment and the dev database (#463, ADR-013).
 * Skipped without the dev credentials, never run on production, and skipped where
 * refunds are not switched on.
 *
 * The payments here are rows written by the test with an order Mercado Pago never
 * saw: no money moves. What a real refund answers is tried by hand in the sandbox.
 */
const expect = baseExpect.configure({ timeout: 30_000 });

const eventId = async (): Promise<string> => (await admin<{ id: string }[]>(`/rest/v1/events?slug=eq.${EVENT}&select=id`))[0]!.id;

async function giveAdmin(userId: string) {
  await admin('/rest/v1/event_members', { method: 'POST', body: JSON.stringify({ id: crypto.randomUUID(), event_id: await eventId(), user_id: userId, role: 'ADMIN' }) });
}

/** A registration with a payment that reads as paid by `type`, as Mercado Pago names it. */
async function paidRegistration(email: string, fullName: string, type: 'ticket' | 'credit_card', userId: string | null = null) {
  const event = await eventId();
  const [registration] = await admin<{ id: string }[]>('/rest/v1/pre_registrations?select=id', {
    method: 'POST',
    body: JSON.stringify({ event_id: event, full_name: fullName, email, cpf: randomCpf(), country: 'BR', category: 'ESTUDANTE_POS', modality: 'ONLINE', locale: 'pt-BR', consent_at: new Date().toISOString(), user_id: userId }),
  });
  // Shaped like a real order id (a ULID after the prefix), and unknown to Mercado Pago.
  const ULID = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const order = `ORDTST01${Array.from(crypto.getRandomValues(new Uint8Array(24)), (byte) => ULID[byte % 32]).join('')}`;
  const [payment] = await admin<{ id: string }[]>('/rest/v1/payments?select=id', {
    method: 'POST',
    body: JSON.stringify({
      event_id: event,
      pre_registration_id: registration!.id,
      status: 'APPROVED',
      amount_cents: 7000,
      fee_tier_ref: 'e2e',
      mp_order_id: order,
      mp_status: 'processed',
      order_snapshot: { id: order, status: 'processed', payments: [{ id: 'PAYE2E', status: 'processed', amount: '70.00', method: type === 'ticket' ? 'boleto' : 'master', type }], refunds: [] },
      paid_at: new Date().toISOString(),
    }),
  });
  return { registrationId: registration!.id, paymentId: payment!.id };
}

async function logIn(page: Page, email: string) {
  await page.goto(`/${EVENT}/conta/entrar`);
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).toHaveURL(new RegExp(`/${EVENT}/minha-area$`));
}

const tokenOf = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('sieamb-auth')!).access_token as string);

interface RefundRow {
  id: string;
  status: string;
  route: string;
  attempts: number;
  mp_error: string | null;
  key_token: string | null;
  pix_key: string | null;
  done_note: string | null;
  cancel_reason: string | null;
}
const refundsOf = (registrationId: string) =>
  admin<RefundRow[]>(`/rest/v1/refunds?pre_registration_id=eq.${registrationId}&select=id,status,route,attempts,mp_error,key_token,pix_key,done_note,cancel_reason&order=created_at.asc`);
const paymentStatus = async (paymentId: string) => (await admin<{ status: string }[]>(`/rest/v1/payments?id=eq.${paymentId}&select=status`))[0]!.status;

/** E-mails written for an address: the kind is in the subject. Test addresses are never really mailed. */
const subjectsTo = async (email: string) =>
  (await admin<{ subject: string }[]>(`/rest/v1/outbox_emails?to_email=eq.${encodeURIComponent(email)}&select=subject&order=created_at.asc`)).map((m) => m.subject);
const noticesOf = async (userId: string) =>
  (await admin<{ kind: string }[]>(`/rest/v1/notifications?user_id=eq.${userId}&select=kind&order=created_at.asc`)).map((n) => n.kind);

/**
 * What an administrator was told about one person's refund, by the subjects of the e-mails written
 * for them. The bell is not read here: its notices are written for all administrators in one step,
 * and the test accounts created and removed by the tests running beside this one can make that
 * step fail for everyone (seen once in twelve runs). The e-mails are written one by one.
 */
const staffMails = async (email: string, personName: string) => (await subjectsTo(email)).filter((subject) => subject.includes(personName));

test.describe('refunds @refunds', () => {
  test.skip(!SUPABASE_URL || !SERVICE_KEY, 'needs SUPABASE_DEV_URL and SUPABASE_DEV_SERVICE_ROLE_KEY');
  test.skip(({ baseURL }) => !isTestDeployment(baseURL), 'runs against dev and preview deployments only');
  test.setTimeout(240_000);

  const made: string[] = [];
  test.afterAll(async () => {
    // A refund holds its payment and registration in place: it goes first.
    for (const email of made) {
      const rows = await admin<{ id: string }[]>(`/rest/v1/pre_registrations?email=eq.${encodeURIComponent(email)}&select=id`).catch(() => []);
      for (const row of rows) {
        await admin(`/rest/v1/refunds?pre_registration_id=eq.${row.id}`, { method: 'DELETE' }).catch(() => undefined);
        await admin(`/rest/v1/payments?pre_registration_id=eq.${row.id}`, { method: 'DELETE' }).catch(() => undefined);
      }
    }
    await cleanupAccounts(made);
  });

  /**
   * Whether this deployment has refunds. Asked without a login, so the answer cannot be
   * mistaken for "this person has no role": 401 where they are on, 404 where they are off.
   */
  async function refundsOn(page: Page): Promise<boolean> {
    const answer = await page.request.get(`/api/v1/admin/refunds?eventSlug=${EVENT}`);
    expect([401, 404]).toContain(answer.status());
    return answer.status() === 401;
  }

  /** Into the panel the way a person goes: through the link in Minha área, with no reload in between. */
  async function openPanel(page: Page, email: string) {
    await logIn(page, email);
    await page.getByTestId('panel-link').click();
    await expect(page).toHaveURL(new RegExp(`/${EVENT}/painel$`));
  }

  test('a boleto goes back by Pix transfer: key asked, given by the person, paid, registration refunded', async ({ page, browser }) => {
    const adminEmail = unique('reembolso-admin');
    const personEmail = unique('reembolso-boleto');
    made.push(adminEmail, personEmail);
    const adminId = await createAccount(adminEmail, 'Administradora Reembolso E2E');
    await giveAdmin(adminId);
    const personId = await createAccount(personEmail, 'Pessoa Boleto E2E');
    const personName = `Pessoa Boleto E2E ${Date.now()}`;
    const { registrationId, paymentId } = await paidRegistration(personEmail, personName, 'ticket', personId);

    test.skip(!(await refundsOn(page)), 'refunds are not switched on in this deployment');
    await openPanel(page, adminEmail);

    // 1. The paid registration offers the refund; a boleto lets the administrator choose the Pix transfer.
    await page.getByLabel('Buscar').fill(personName);
    const row = page.getByTestId('registration-row');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Paga');
    await row.getByRole('button', { name: 'Reembolsar' }).click();
    const start = row.getByTestId('refund-start-form');
    await expect(start).toContainText('pago com boleto');
    await start.getByRole('radio').nth(1).check();
    await expect(start).toContainText('A pessoa recebe um e-mail pedindo a chave Pix.');
    // Without a reason nothing is asked.
    await start.getByRole('button', { name: 'Confirmar reembolso' }).click();
    await expect(start.getByRole('alert')).toBeVisible();
    expect(await refundsOf(registrationId)).toHaveLength(0);
    await start.getByLabel('Motivo').fill('não poderá participar');
    await start.getByRole('button', { name: 'Confirmar reembolso' }).click();

    // 2. The tab says where it stands and what is next.
    await expect(page).toHaveURL(new RegExp(`/${EVENT}/painel/reembolsos$`));
    const card = page.getByRole('article', { name: personName });
    await expect(card.getByTestId('refund-status')).toHaveText('Aguardando a chave Pix');
    await expect(card.getByTestId('refund-now')).toContainText(`Aguarde: ${personName} recebeu um e-mail com o link para informar a chave Pix`);
    await expect(card.locator('li[data-step="keyReceived"]')).toHaveAttribute('data-state', 'current');
    await expect(card).toContainText('Motivo: não poderá participar');
    let [refund] = await refundsOf(registrationId);
    expect(refund).toMatchObject({ status: 'AWAITING_KEY', route: 'PIX_TRANSFER', attempts: 0, pix_key: null });
    expect(refund!.key_token).toMatch(/^[0-9a-f-]{36}$/);
    const keyToken = refund!.key_token!;
    // Nothing was asked of Mercado Pago, and the registration is still paid.
    expect(await paymentStatus(paymentId)).toBe('APPROVED');
    await expect.poll(() => subjectsTo(personEmail)).toContainEqual(expect.stringContaining('chave Pix'));
    await expect.poll(() => noticesOf(personId)).toContain('refund.keyRequest');
    await expect.poll(() => staffMails(adminEmail, personName)).toEqual([`Reembolso por Pix: chave pedida a ${personName}`]);

    // 3. A second refund of the same registration is refused.
    const token = await tokenOf(page);
    const second = await page.request.post('/api/v1/admin/refund-start', { headers: { authorization: `Bearer ${token}` }, data: { eventSlug: EVENT, id: registrationId, reason: 'de novo', route: 'PIX_TRANSFER' } });
    expect(second.status()).toBe(409);
    expect(await second.json()).toEqual({ error: 'refund_exists' });

    // 4. The person, not logged in, gives the key through the link of the e-mail.
    const visitor = await browser.newContext({ locale: 'pt-BR', extraHTTPHeaders: process.env.E2E_BYPASS_TOKEN ? { 'x-sieamb-e2e': process.env.E2E_BYPASS_TOKEN } : {} });
    const form = await visitor.newPage();
    await form.goto(`/${EVENT}/reembolso/chave?t=${crypto.randomUUID()}`);
    await expect(form.getByTestId('refund-key-problem')).toContainText('Este link não é mais válido.');
    await form.goto(`/${EVENT}/reembolso/chave?t=${keyToken}`);
    await expect(form.getByTestId('refund-key-intro')).toContainText(/Pessoa, a organização do .+ vai devolver R\$\s70,00 da sua inscrição por transferência Pix/);
    await form.getByLabel('Tipo de chave').selectOption({ label: 'Celular' });
    await form.getByLabel('Chave Pix').fill('123');
    await form.getByRole('button', { name: 'Enviar chave' }).click();
    await expect(form.getByRole('alert')).toContainText('Chave inválida. Confira o tipo e a chave.');
    await form.getByLabel('Chave Pix').fill('(83) 99999-0000');
    await form.getByRole('button', { name: 'Enviar chave' }).click();
    await expect(form.getByTestId('refund-key-received')).toContainText('Chave recebida');
    // Coming back to the link says it is there, without showing it.
    await form.reload();
    await expect(form.getByTestId('refund-key-received')).toContainText('Já recebemos sua chave');
    await expect(form.locator('body')).not.toContainText('99999');
    await visitor.close();
    [refund] = await refundsOf(registrationId);
    expect(refund).toMatchObject({ status: 'KEY_RECEIVED', pix_key: 'PHONE:+5583999990000' });
    await expect.poll(() => staffMails(adminEmail, personName)).toContain(`Reembolso por Pix: chave recebida de ${personName}`);

    // 5. The administrator sees the key and what to do with it, then marks the Pix as paid.
    await page.reload();
    await expect(card.getByTestId('refund-status')).toHaveText('Chave recebida: fazer o Pix');
    await expect(card.getByTestId('refund-key')).toContainText('Chave Pix (celular): +5583999990000');
    await expect(card.locator('.refund__todo li')).toHaveCount(3);
    await expect(card.locator('.refund__todo')).toContainText(`confira se o nome do recebedor é ${personName}`);
    await expect(page.getByTestId('refunds-count')).toHaveText(/\(\d+\)/);
    await card.getByRole('button', { name: 'Marcar como pago' }).click();
    const paid = card.getByTestId('refund-form-paid');
    await expect(paid).toContainText('isso não pode ser desfeito');
    await paid.getByLabel('Quando e como o Pix foi feito').fill('Pix feito hoje, teste automático');
    await paid.getByRole('button', { name: 'Confirmar que o Pix foi feito' }).click();

    // 6. Done: out of the "in progress" list, the key erased, the registration refunded.
    await expect(card).toHaveCount(0);
    await page.getByLabel('Mostrar').selectOption({ label: 'Todos' });
    await expect(card.getByTestId('refund-status')).toHaveText('Concluído');
    await expect(card.getByTestId('refund-now')).toContainText('foi marcado como pago, a chave foi apagada');
    await expect(card.getByTestId('refund-now')).toContainText('Pix feito hoje, teste automático');
    await expect(card.getByTestId('refund-key')).toHaveCount(0);
    [refund] = await refundsOf(registrationId);
    expect(refund).toMatchObject({ status: 'DONE', pix_key: null, key_token: null, done_note: 'Pix feito hoje, teste automático' });
    expect(await paymentStatus(paymentId)).toBe('REFUNDED');
    await expect.poll(() => noticesOf(personId)).toContain('refund.paid');
    await expect.poll(() => staffMails(adminEmail, personName)).toEqual([
      `Reembolso por Pix: chave pedida a ${personName}`,
      `Reembolso por Pix: chave recebida de ${personName}`,
      `Reembolso por Pix pago: ${personName}`,
    ]);

    await page.goto(`/${EVENT}/painel`);
    await page.getByLabel('Buscar').fill(personName);
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Reembolsada');
    await expect(row.getByRole('button', { name: 'Reembolsar' })).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Enviar lembrete' })).toHaveCount(0);

    // 7. The link of the e-mail died with the refund.
    const dead = await page.request.get(`/api/v1/admin/refund-key?token=${keyToken}`);
    expect(dead.status()).toBe(404);

    // 8. The person sees the registration as refunded, with no way to pay again.
    const personContext = await browser.newContext({ locale: 'pt-BR', extraHTTPHeaders: process.env.E2E_BYPASS_TOKEN ? { 'x-sieamb-e2e': process.env.E2E_BYPASS_TOKEN } : {} });
    const mine = await personContext.newPage();
    await logIn(mine, personEmail);
    const registrationCard = mine.getByTestId('registration-card');
    await expect(registrationCard).toContainText('Inscrição reembolsada');
    await expect(registrationCard.getByRole('link', { name: /Pagar/ })).toHaveCount(0);
    const payToken = (await admin<{ pay_token: string }[]>(`/rest/v1/pre_registrations?id=eq.${registrationId}&select=pay_token`))[0]!.pay_token;
    const again = await mine.request.post('/api/v1/payments/orders', { data: { token: payToken } });
    expect(again.status()).toBe(409);
    expect(await again.json()).toEqual({ error: 'registration_refunded' });
    await personContext.close();
  });

  test('Mercado Pago refuses: the tab says why, and the administrator cancels the request', async ({ page }) => {
    const adminEmail = unique('reembolso-admin2');
    const personEmail = unique('reembolso-cartao');
    made.push(adminEmail, personEmail);
    const adminId = await createAccount(adminEmail, 'Administradora Reembolso E2E');
    await giveAdmin(adminId);
    const personName = `Pessoa Cartão E2E ${Date.now()}`;
    const { registrationId, paymentId } = await paidRegistration(personEmail, personName, 'credit_card');

    test.skip(!(await refundsOn(page)), 'refunds are not switched on in this deployment');
    await openPanel(page, adminEmail);
    const listed = await (await page.request.get(`/api/v1/admin/refunds?eventSlug=${EVENT}`, { headers: { authorization: `Bearer ${await tokenOf(page)}` } })).json();
    test.skip(!listed.mercadoPago, 'Mercado Pago is not set up in this deployment');

    // 1. A card only goes back through Mercado Pago: nothing to choose.
    await page.getByLabel('Buscar').fill(personName);
    const row = page.getByTestId('registration-row');
    await expect(row).toHaveCount(1);
    await row.getByRole('button', { name: 'Reembolsar' }).click();
    const start = row.getByTestId('refund-start-form');
    await expect(start).toContainText('pago com cartão');
    await expect(start.getByRole('radio')).toHaveCount(0);
    await start.getByLabel('Motivo').fill('pagamento em duplicidade');
    await start.getByRole('button', { name: 'Confirmar reembolso' }).click();

    // 2. Mercado Pago does not know this order: refused, nothing returned, the three ways out.
    await expect(page).toHaveURL(new RegExp(`/${EVENT}/painel/reembolsos$`));
    const card = page.getByRole('article', { name: personName });
    await expect(card.getByTestId('refund-status')).toHaveText('Recusado pelo Mercado Pago');
    await expect(card.getByTestId('refund-now')).toContainText('Nenhum valor foi devolvido e a inscrição continua paga.');
    await expect(card.getByTestId('refund-refusal')).toContainText('o Mercado Pago não encontrou este pedido.');
    await expect(card.locator('li[data-step="refused"]')).toHaveAttribute('data-state', 'failed');
    for (const name of ['Tentar de novo', 'Devolver por Pix', 'Cancelar o pedido']) await expect(card.getByRole('button', { name })).toBeVisible();
    let [refund] = await refundsOf(registrationId);
    expect(refund).toMatchObject({ status: 'FAILED', route: 'MERCADO_PAGO', attempts: 1 });
    expect(refund!.mp_error).toMatch(/not_found/);
    expect(await paymentStatus(paymentId)).toBe('APPROVED');
    // One notice per outcome: a refusal that comes at once is told as a refusal, not as "started" and then "refused".
    await expect.poll(() => staffMails(adminEmail, personName)).toEqual([`Reembolso recusado pelo Mercado Pago: ${personName}`]);
    // The person hears nothing about a refund that did not happen.
    expect((await subjectsTo(personEmail)).filter((subject) => /eembols/.test(subject))).toEqual([]);

    // 3. Trying again is refused again, and counted.
    await card.getByRole('button', { name: 'Tentar de novo' }).click();
    await expect.poll(async () => (await refundsOf(registrationId))[0]!.attempts).toBe(2);
    await expect(card.getByTestId('refund-status')).toHaveText('Recusado pelo Mercado Pago');

    // 4. The request is cancelled with a reason; the registration stays paid and can be refunded again.
    await card.getByRole('button', { name: 'Cancelar o pedido' }).click();
    const cancel = card.getByTestId('refund-form-cancel');
    await cancel.getByLabel('Motivo do cancelamento').fill('pedido feito por engano');
    await cancel.getByRole('button', { name: 'Cancelar o pedido de reembolso' }).click();
    await expect(card).toHaveCount(0);
    [refund] = await refundsOf(registrationId);
    expect(refund).toMatchObject({ status: 'CANCELLED', cancel_reason: 'pedido feito por engano' });
    expect(await paymentStatus(paymentId)).toBe('APPROVED');
    await expect.poll(() => staffMails(adminEmail, personName)).toEqual([
      `Reembolso recusado pelo Mercado Pago: ${personName}`,
      `Reembolso recusado pelo Mercado Pago: ${personName}`,
      `Reembolso cancelado: ${personName}`,
    ]);
    await page.goto(`/${EVENT}/painel`);
    await page.getByLabel('Buscar').fill(personName);
    await expect(row).toContainText('Paga');
    await expect(row.getByRole('button', { name: 'Reembolsar' })).toBeVisible();
  });

  test('an organiser follows the refunds and cannot act; a visitor reaches nothing', async ({ page }) => {
    const organiserEmail = unique('reembolso-org');
    made.push(organiserEmail);
    const organiserId = await createAccount(organiserEmail, 'Organizadora Reembolso E2E');
    await admin('/rest/v1/event_members', { method: 'POST', body: JSON.stringify({ id: crypto.randomUUID(), event_id: await eventId(), user_id: organiserId, role: 'ORGANIZER' }) });

    // A visitor gets "log in first", never a list.
    test.skip(!(await refundsOn(page)), 'refunds are not switched on in this deployment');
    await openPanel(page, organiserEmail);
    const headers = { authorization: `Bearer ${await tokenOf(page)}` };
    const listed = await (await page.request.get(`/api/v1/admin/refunds?eventSlug=${EVENT}`, { headers })).json();
    expect(listed.canAct).toBe(false);
    expect(listed.refunds.every((r: { pixKey?: unknown }) => r.pixKey === undefined || r.pixKey === null)).toBe(true);
    for (const action of ['refund-start', 'refund-check', 'refund-retry', 'refund-switch', 'refund-key-request', 'refund-key-set', 'refund-paid', 'refund-cancel']) {
      const answer = await page.request.post(`/api/v1/admin/${action}`, { headers, data: { eventSlug: EVENT, id: crypto.randomUUID(), refundId: crypto.randomUUID(), reason: 'tentativa', note: 'tentativa', type: 'CPF', key: '52998224725' } });
      expect([action, answer.status()]).toEqual([action, 403]);
    }
    await page.getByRole('link', { name: /Reembolsos/ }).click();
    await expect(page).toHaveURL(new RegExp(`/${EVENT}/painel/reembolsos$`));
    await expect(page.getByTestId('refunds-counts')).toBeVisible();
  });
});
