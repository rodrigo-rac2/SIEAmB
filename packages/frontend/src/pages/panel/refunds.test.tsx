import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthState } from '../../contexts/AuthContext';
import { EventProvider } from '../../contexts/EventContext';
import { refundNeedsAction, type PanelRefund, type PanelRegistration } from '../../services/admin';
import { MyAreaPage } from '../account/MyAreaPage';
import { noticeLink } from '../account/NotificationsPage';
import { RefundKeyPage } from '../RefundKeyPage';
import { PanelPage, type PanelTab } from './PanelPage';
import { stepsOf } from './RefundsTab';

// Refunds on the screens (ADR-013): the tab that guides the organisers step by step, the
// button on a paid registration, the form where the person gives the Pix key, and the
// refunded state in the panel and in Minha área.

const auth = (over: Partial<AuthState> = {}): AuthState => ({
  enabled: true,
  loading: false,
  email: 'najara@ufcg.edu.br',
  accessToken: 'access-token-1',
  signIn: vi.fn(async () => null),
  signOut: vi.fn(async () => undefined),
  verifyLink: vi.fn(async () => true),
  ...over,
});

function Where() {
  const location = useLocation();
  return <p data-testid="where">{location.pathname + location.search}</p>;
}

function mount(path: string, element: ReactElement, state: AuthState = auth()) {
  const pattern = path.split('?')[0]!.replace(/^\/[^/]+/, '/:eventSlug');
  return render(
    <AuthContext.Provider value={state}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={pattern} element={<EventProvider>{element}</EventProvider>} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>,
  );
}

const PATHS: Partial<Record<PanelTab, string>> = { registrations: '/2027/painel', refunds: '/2027/painel/reembolsos' };
const panel = (tab: PanelTab) => mount(PATHS[tab]!, <PanelPage tab={tab} />);

interface Call {
  url: string;
  method: string;
  body: Record<string, unknown> | null;
  authorization: string | null;
}
type Answer = { status?: number; body: unknown };
type Entry = Answer | ((call: Call) => Answer | Promise<Answer>);

function stubApi(answers: Record<string, Entry>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const key = input.split('?')[0]!.split('/').pop()!;
      const call: Call = {
        url: input,
        method: init.method ?? 'GET',
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null,
        authorization: new Headers(init.headers).get('authorization'),
      };
      calls.push(call);
      const entry = answers[key];
      const answer = typeof entry === 'function' ? await entry(call) : entry;
      if (!answer) return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
      return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
    }),
  );
  return calls;
}

const members = (role: 'ADMIN' | 'ORGANIZER' = 'ADMIN') => ({ body: { role, canManage: [], members: [], invites: [], owner: false, accounts: [] } });

const refund = (over: Partial<PanelRefund> = {}): PanelRefund => ({
  id: 'ref-1',
  registrationId: 'reg-1',
  fullName: 'Maria Clara de Souza',
  email: 'maria@ufcg.edu.br',
  paidAt: '2026-11-20T12:00:00.000Z',
  paidWith: 'card',
  route: 'MERCADO_PAGO',
  status: 'PROCESSING',
  amountCents: 7000,
  reason: 'não poderá participar',
  createdAt: '2026-12-15T12:00:00.000Z',
  askedInPanel: true,
  requestedBy: 'Najara Escarião',
  attempts: 0,
  mpError: null,
  keyGivenAt: null,
  keyGivenBy: null,
  pixKey: null,
  doneAt: null,
  doneBy: null,
  doneNote: null,
  cancelledAt: null,
  cancelledBy: null,
  cancelReason: null,
  ...over,
});
const FAILED = refund({ status: 'FAILED', attempts: 1, mpError: 'cannot_refund_order' });
const AWAITING = refund({ route: 'PIX_TRANSFER', status: 'AWAITING_KEY', attempts: 1, mpError: 'cannot_refund_order' });
const WITH_KEY = refund({ route: 'PIX_TRANSFER', status: 'KEY_RECEIVED', attempts: 1, mpError: 'cannot_refund_order', keyGivenAt: '2026-12-15T13:00:00.000Z', pixKey: { type: 'PHONE', value: '+5583981148861' } });

const refunds = (rows: PanelRefund[], over: { canAct?: boolean; mercadoPago?: boolean } = {}) => {
  const canAct = over.canAct ?? true;
  return {
    body: {
      role: canAct ? 'ADMIN' : 'ORGANIZER',
      canAct,
      mercadoPago: over.mercadoPago ?? true,
      // The server never sends a key to someone who cannot pay it.
      refunds: canAct ? rows : rows.map(({ pixKey: _key, ...rest }) => rest),
    },
  };
};

const registration = (over: Partial<PanelRegistration> = {}): PanelRegistration => ({
  id: 'reg-1',
  fullName: 'Maria Clara de Souza',
  email: 'maria@ufcg.edu.br',
  cpf: '52998224725',
  passport: null,
  country: 'BR',
  institution: 'UFCG',
  category: 'ESTUDANTE_POS',
  createdAt: '2026-11-10T12:00:00.000Z',
  hasAccount: false,
  byOrganiser: false,
  state: 'PAID',
  payment: 'PAID',
  paidCents: 7000,
  paidAt: '2026-11-20T12:00:00.000Z',
  paidWith: 'card',
  refund: null,
  canRefund: true,
  manual: null,
  deleted: null,
  ...over,
});
const registrations = (rows: PanelRegistration[], role: 'ADMIN' | 'ORGANIZER' = 'ADMIN', refunded = 0) => ({
  body: { role, counts: { total: rows.length, confirmed: rows.length - refunded, pending: 0, unpaid: 0, refunded, cancelled: 0, deleted: 0 }, registrations: rows },
});

const card = (name = 'Maria Clara de Souza') => screen.getByRole('article', { name });
const stepStates = (within_: HTMLElement) =>
  [...within(within_).getByTestId('refund-steps').querySelectorAll('li')].map((li) => `${li.getAttribute('data-step')}:${li.getAttribute('data-state')}`);
const buttons = (within_: HTMLElement) => within(within_).queryAllByRole('button').map((b) => b.textContent);

beforeEach(() => {
  vi.stubEnv('VITE_REFUNDS_ENABLED', 'true');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// ───────────────────────────── The switch ─────────────────────────────

describe('where refunds are not switched on', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_REFUNDS_ENABLED', 'false');
  });

  it('the tab does not exist, in the menu or by its address, and nothing is asked of the server about refunds', async () => {
    const calls = stubApi({ members: members(), registrations: registrations([registration()]), duplicates: { body: { pairs: [] } }, refunds: refunds([FAILED]) });
    const first = panel('registrations');
    await screen.findByTestId('registration-row');
    expect(screen.queryByRole('link', { name: /Reembolsos/ })).not.toBeInTheDocument();
    // Even if the server said a refund could be started, the button is not there.
    expect(screen.queryByTestId('refund-open')).not.toBeInTheDocument();
    first.unmount();

    panel('refunds');
    expect(await screen.findByText('Página não encontrada')).toBeInTheDocument();
    expect(calls.some((c) => c.url.includes('refund'))).toBe(false);
  });

  it('the form of the Pix key does not exist and does not use the link', async () => {
    const calls = stubApi({ 'refund-key': { body: { eventName: 'II SIEAmB', firstName: 'Maria', amountCents: 7000, received: false } } });
    mount('/2027/reembolso/chave?t=11111111-1111-4111-8111-111111111111', <RefundKeyPage />);
    expect(await screen.findByText('Página não encontrada')).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it('a refunded registration still reads as refunded, in the list and in the filter', async () => {
    stubApi({ members: members(), registrations: registrations([registration({ state: 'REFUNDED', payment: 'REFUNDED', paidCents: null, canRefund: undefined, refund: undefined })], 'ADMIN', 1), duplicates: { body: { pairs: [] } } });
    panel('registrations');
    const row = await screen.findByTestId('registration-row');
    expect(within(row).getAllByText('Reembolsada').length).toBeGreaterThan(0);
    expect(screen.getByTestId('panel-counts')).toHaveTextContent('1 inscrições: 0 confirmadas, 0 com pagamento em processamento, 0 sem pagamento, 1 reembolsadas, 0 canceladas.');
    expect(screen.getByRole('option', { name: 'Reembolsada' })).toBeInTheDocument();
  });
});

// ───────────────────────────── The tab ─────────────────────────────

describe('the Reembolsos tab', () => {
  it('is offered to administrators and organisers, with the number that waits for an administrator on it', async () => {
    stubApi({ members: members(), registrations: registrations([registration()]), duplicates: { body: { pairs: [] } }, refunds: refunds([FAILED, WITH_KEY, AWAITING, refund({ id: 'r5', mpError: 'no_answer' }), refund({ id: 'r6' })]) });
    const admin = panel('registrations');
    const tab = await screen.findByRole('link', { name: /Reembolsos/ });
    expect(tab).toHaveAttribute('href', '/2027/painel/reembolsos');
    // Refused, key received and no answer wait for someone; waiting for the key or for Mercado Pago do not.
    expect(await screen.findByTestId('refunds-count')).toHaveTextContent('(3)');
    admin.unmount();

    stubApi({ members: members('ORGANIZER'), registrations: registrations([registration({ canRefund: false })], 'ORGANIZER'), refunds: refunds([FAILED], { canAct: false }) });
    panel('registrations');
    expect(await screen.findByRole('link', { name: /Reembolsos/ })).toBeInTheDocument();
    await screen.findByTestId('registration-row');
    expect(screen.queryByTestId('refunds-count')).not.toBeInTheDocument();
  });

  it('says so when there are none, and when none is in progress', async () => {
    stubApi({ members: members(), refunds: refunds([]) });
    const none = panel('refunds');
    expect(await screen.findByTestId('refunds-empty')).toHaveTextContent('Nenhum reembolso nesta edição.');
    expect(screen.getByTestId('refunds-counts')).toHaveTextContent('0 em andamento, 0 aguardando uma ação sua, 0 concluídos.');
    expect(screen.getByText(/use "Reembolsar" na inscrição paga/)).toBeInTheDocument();
    none.unmount();

    stubApi({ members: members(), refunds: refunds([refund({ status: 'DONE', doneAt: '2026-12-15T12:01:00.000Z' })]) });
    panel('refunds');
    expect(await screen.findByTestId('refunds-empty')).toHaveTextContent('Nenhum reembolso em andamento.');
    expect(screen.getByTestId('refunds-counts')).toHaveTextContent('0 em andamento, 0 aguardando uma ação sua, 1 concluídos.');
    await userEvent.selectOptions(screen.getByLabelText('Mostrar'), 'Todos');
    expect(screen.getAllByTestId('refund-card')).toHaveLength(1);
  });

  it('puts first what waits for the person looking, hides what is over until asked, and asks with the session token', async () => {
    const calls = stubApi({
      members: members(),
      refunds: refunds([
        refund({ id: 'a', fullName: 'Ana Concluída', status: 'DONE', createdAt: '2026-12-15T09:00:00.000Z' }),
        refund({ id: 'b', fullName: 'Bia Aguardando', createdAt: '2026-12-15T10:00:00.000Z' }),
        { ...WITH_KEY, id: 'c', fullName: 'Caio Chave', createdAt: '2026-12-14T10:00:00.000Z' },
        { ...FAILED, id: 'd', fullName: 'Davi Recusado', createdAt: '2026-12-15T11:00:00.000Z' },
        refund({ id: 'e', fullName: 'Eva Cancelada', status: 'CANCELLED', createdAt: '2026-12-15T12:00:00.000Z' }),
      ]),
    });
    panel('refunds');
    await screen.findAllByTestId('refund-card');
    const names = () => screen.getAllByTestId('refund-card').map((c) => within(c).getByRole('heading', { level: 3 }).textContent);
    expect(names()).toEqual(['Davi Recusado', 'Caio Chave', 'Bia Aguardando']);
    expect(screen.getByTestId('refunds-counts')).toHaveTextContent('3 em andamento, 2 aguardando uma ação sua, 1 concluídos.');
    await userEvent.selectOptions(screen.getByLabelText('Mostrar'), 'Todos');
    expect(names()).toEqual(['Davi Recusado', 'Caio Chave', 'Bia Aguardando', 'Eva Cancelada', 'Ana Concluída']);
    const asked = calls.find((c) => c.url.includes('/refunds'))!;
    expect(asked).toMatchObject({ url: '/api/v1/admin/refunds?eventSlug=2027', method: 'GET', authorization: 'Bearer access-token-1' });
  });

  it('shows whose it is, how much, how it was paid, who asked and why', async () => {
    stubApi({ members: members(), refunds: refunds([FAILED]) });
    panel('refunds');
    const c = await screen.findByRole('article', { name: 'Maria Clara de Souza' });
    expect(c).toHaveTextContent('maria@ufcg.edu.br');
    expect(c).toHaveTextContent(/R\$\s70,00 pago com cartão em 20\/11\/2026/);
    expect(c).toHaveTextContent('devolução pelo Mercado Pago');
    expect(c).toHaveTextContent('Pedido por Najara Escarião em 15/12/2026. Motivo: não poderá participar');
    expect(within(c).getByTestId('refund-status')).toHaveTextContent('Recusado pelo Mercado Pago');
  });

  it('says when Mercado Pago is not set up', async () => {
    stubApi({ members: members(), refunds: refunds([FAILED], { mercadoPago: false }) });
    panel('refunds');
    await screen.findByTestId('refund-card');
    expect(screen.getByText('O Mercado Pago não está configurado neste ambiente: só a devolução por Pix funciona.')).toBeInTheDocument();
    // Trying again makes no sense there; paying back by Pix and cancelling do.
    expect(buttons(card())).toEqual(['Devolver por Pix', 'Cancelar o pedido']);
  });

  it('a failure to load is said, and a person with no role sees "not found"', async () => {
    stubApi({ members: members(), refunds: { status: 500, body: { error: 'server_error' } } });
    const failed = panel('refunds');
    expect(await screen.findByRole('alert')).toHaveTextContent('Algo deu errado. Tente de novo em instantes.');
    failed.unmount();
    stubApi({ members: { status: 404, body: { error: 'not_found' } }, refunds: { status: 404, body: { error: 'not_found' } } });
    panel('refunds');
    expect(await screen.findByText('Página não encontrada')).toBeInTheDocument();
  });
});

// ───────────────────────────── Each step, guided ─────────────────────────────

describe('what each refund tells the administrator to do', () => {
  const open = async (row: PanelRefund, over: { canAct?: boolean; mercadoPago?: boolean } = {}) => {
    stubApi({ members: members(over.canAct === false ? 'ORGANIZER' : 'ADMIN'), refunds: refunds([row], over) });
    panel('refunds');
    if (row.status === 'DONE' || row.status === 'CANCELLED') await userEvent.selectOptions(await screen.findByLabelText('Mostrar'), 'Todos');
    return screen.findByTestId('refund-card');
  };

  it('waiting for Mercado Pago: nothing to do, only "check"', async () => {
    const c = await open(refund());
    expect(stepStates(c)).toEqual(['asked:done', 'mercadoPago:current', 'closed:todo']);
    expect(within(c).getByTestId('refund-now')).toHaveTextContent('Nada por enquanto. O Mercado Pago recebeu o pedido e ainda não confirmou.');
    expect(within(c).getByTestId('refund-now')).not.toHaveClass('refund__now--act');
    expect(buttons(c)).toEqual(['Verificar no Mercado Pago']);
    expect(within(c).getByText('Mercado Pago devolve o valor').closest('li')).toHaveAttribute('aria-current', 'step');
  });

  it('no answer from Mercado Pago: check, or send the same request again', async () => {
    const c = await open(refund({ mpError: 'no_answer' }));
    expect(within(c).getByTestId('refund-now')).toHaveTextContent('O Mercado Pago não respondeu, e ainda não se sabe se o valor foi devolvido.');
    expect(within(c).getByTestId('refund-now')).toHaveTextContent('sem risco de devolver duas vezes');
    expect(within(c).getByTestId('refund-now')).toHaveClass('refund__now--act');
    expect(buttons(c)).toEqual(['Verificar no Mercado Pago', 'Enviar o pedido de novo']);
  });

  it.each([
    ['cannot_refund_order', 'o Mercado Pago não permite reembolsar este pedido agora. As causas mais comuns são saldo insuficiente na conta do Mercado Pago e o prazo de 180 dias vencido. (código cannot_refund_order)'],
    ['refund_amount_exceeds', 'o valor pedido é maior que o disponível para reembolso. (código refund_amount_exceeds)'],
    ['order_not_found', 'o Mercado Pago não encontrou este pedido. (código order_not_found)'],
    ['invalid_credentials', 'o Mercado Pago recusou as credenciais do site. Fale com o dono do site. (código invalid_credentials)'],
    ['something_new', 'o Mercado Pago não detalhou o motivo. (código something_new)'],
    ['http_400', 'o Mercado Pago não detalhou o motivo. (código http_400)'],
  ])('refused (%s): says why and offers the three ways out', async (code, why) => {
    const c = await open({ ...FAILED, mpError: code });
    expect(stepStates(c)).toEqual(['asked:done', 'refused:failed', 'closed:todo']);
    expect(within(c).getByTestId('refund-now')).toHaveTextContent('Nenhum valor foi devolvido e a inscrição continua paga. Escolha: tentar de novo, devolver por transferência Pix ou cancelar o pedido.');
    expect(within(c).getByTestId('refund-refusal')).toHaveTextContent(`Motivo: ${why}`);
    expect(buttons(c)).toEqual(['Tentar de novo', 'Devolver por Pix', 'Cancelar o pedido']);
    expect(within(c).getByTestId('refund-now')).toHaveClass('refund__now--act');
  });

  it('waiting for the Pix key: wait, remind, or type the key', async () => {
    const c = await open(AWAITING);
    expect(stepStates(c)).toEqual(['asked:done', 'refused:failed', 'keyAsked:done', 'keyReceived:current', 'pix:todo', 'closed:todo']);
    expect(within(c).getByTestId('refund-now')).toHaveTextContent('Aguarde: Maria Clara de Souza recebeu um e-mail com o link para informar a chave Pix');
    expect(buttons(c)).toEqual(['Reenviar o pedido da chave', 'Informar a chave', 'Cancelar o pedido']);
    expect(within(c).queryByTestId('refund-key')).not.toBeInTheDocument();
  });

  it('a boleto that went straight to Pix has no "refused" step', async () => {
    const c = await open({ ...AWAITING, attempts: 0, mpError: null, paidWith: 'boleto' });
    expect(stepStates(c)).toEqual(['asked:done', 'keyAsked:done', 'keyReceived:current', 'pix:todo', 'closed:todo']);
    expect(c).toHaveTextContent('pago com boleto');
    expect(c).toHaveTextContent('devolução por transferência Pix');
  });

  it('key received: shows the key and the three things to do, in order', async () => {
    const c = await open(WITH_KEY);
    expect(stepStates(c)).toEqual(['asked:done', 'refused:failed', 'keyAsked:done', 'keyReceived:done', 'pix:current', 'closed:todo']);
    expect(within(c).getByTestId('refund-key')).toHaveTextContent('Chave Pix (celular): +5583981148861');
    expect(within(c).getByTestId('refund-key')).toHaveTextContent('Informada pela pessoa em 15/12/2026.');
    const todo = [...c.querySelectorAll('.refund__todo li')].map((li) => li.textContent);
    expect(todo).toHaveLength(3);
    expect(todo[0]).toMatch(/Faça um Pix de R\$\s70,00 para a chave acima, pela conta da organização\./);
    expect(todo[1]).toBe('Antes de confirmar no banco, confira se o nome do recebedor é Maria Clara de Souza.');
    expect(todo[2]).toBe('Depois de feito, clique em "Marcar como pago".');
    expect(buttons(c)).toEqual(['Corrigir a chave', 'Marcar como pago', 'Cancelar o pedido']);
    expect(within(c).getByTestId('refund-now')).toHaveClass('refund__now--act');
  });

  it('a key typed by an administrator says who typed it', async () => {
    const c = await open({ ...WITH_KEY, keyGivenBy: 'Rodrigo Dono', pixKey: { type: 'CPF', value: '52998224725' } });
    expect(within(c).getByTestId('refund-key')).toHaveTextContent('Chave Pix (CPF): 52998224725');
    expect(within(c).getByTestId('refund-key')).toHaveTextContent('Registrada por Rodrigo Dono em 15/12/2026.');
  });

  it.each([
    ['card', 'O valor volta na fatura do cartão da pessoa, no prazo do banco emissor.'],
    ['pix', 'O valor volta para a conta de onde o Pix foi enviado.'],
    ['boleto', 'O valor fica na conta do Mercado Pago da pessoa.'],
  ] as const)('done through Mercado Pago (%s): nothing to do, and where the money went', async (paidWith, where) => {
    const c = await open(refund({ status: 'DONE', paidWith, doneAt: '2026-12-15T12:01:00.000Z' }));
    expect(stepStates(c)).toEqual(['asked:done', 'mercadoPago:done', 'closed:done']);
    expect(within(c).getByTestId('refund-now')).toHaveTextContent(/Nada\. O Mercado Pago devolveu R\$\s70,00, a inscrição aparece como Reembolsada e a pessoa foi avisada por e-mail\./);
    expect(within(c).getByTestId('refund-now')).toHaveTextContent(where);
    expect(buttons(c)).toEqual([]);
    expect(within(c).getByTestId('refund-status')).toHaveTextContent('Concluído');
  });

  it('done by Pix: who marked it, when, and the note', async () => {
    const c = await open({ ...WITH_KEY, status: 'DONE', pixKey: null, doneAt: '2026-12-16T12:00:00.000Z', doneBy: 'Rodrigo Dono', doneNote: 'Pix feito em 16/12, comprovante 123' });
    expect(stepStates(c)).toEqual(['asked:done', 'refused:failed', 'keyAsked:done', 'keyReceived:done', 'pix:done', 'closed:done']);
    expect(within(c).getByTestId('refund-now')).toHaveTextContent(/Nada\. O Pix de R\$\s70,00 foi marcado como pago, a chave foi apagada/);
    expect(within(c).getByTestId('refund-now')).toHaveTextContent('Marcado como pago por Rodrigo Dono em 16/12/2026. Pix feito em 16/12, comprovante 123');
    expect(within(c).queryByTestId('refund-key')).not.toBeInTheDocument();
    expect(buttons(c)).toEqual([]);
  });

  it('made at Mercado Pago, outside the panel: says so', async () => {
    const c = await open(refund({ status: 'DONE', askedInPanel: false, requestedBy: null, reason: 'Reembolso feito diretamente no Mercado Pago', doneAt: '2026-12-15T12:00:00.000Z' }));
    expect(stepStates(c)).toEqual(['seen:done', 'closed:done']);
    expect(c).toHaveTextContent('Feito diretamente no Mercado Pago, fora do painel. Registrado em 15/12/2026.');
    expect(within(c).getByTestId('refund-now')).toHaveTextContent(/Nada\. O reembolso de R\$\s70,00 foi feito diretamente no Mercado Pago\./);
  });

  it('cancelled: who, when and why, and nothing to do', async () => {
    const c = await open({ ...FAILED, status: 'CANCELLED', cancelledAt: '2026-12-15T15:00:00.000Z', cancelledBy: 'Najara Escarião', cancelReason: 'pedido feito por engano' });
    expect(stepStates(c)).toEqual(['asked:done', 'refused:failed', 'cancelled:failed', 'closed:todo']);
    expect(within(c).getByTestId('refund-now')).toHaveTextContent('Nada. O pedido foi cancelado, nenhum valor foi devolvido e a inscrição continua como estava.');
    expect(within(c).getByTestId('refund-now')).toHaveTextContent('Cancelado por Najara Escarião em 15/12/2026. Motivo: pedido feito por engano');
    expect(buttons(c)).toEqual([]);
  });

  it('cancelled after the key had arrived keeps that step as done', () => {
    expect(stepsOf({ ...WITH_KEY, status: 'CANCELLED' }).map((s) => `${s.key}:${s.state}`)).toEqual(['asked:done', 'refused:failed', 'keyAsked:done', 'keyReceived:done', 'pix:todo', 'cancelled:failed', 'closed:todo']);
    expect(stepsOf({ ...AWAITING, status: 'CANCELLED' }).map((s) => `${s.key}:${s.state}`)).toEqual(['asked:done', 'refused:failed', 'keyAsked:done', 'keyReceived:todo', 'pix:todo', 'cancelled:failed', 'closed:todo']);
  });

  it.each([refund(), FAILED, AWAITING, WITH_KEY])('an organiser follows it ($status) without buttons and without the key', async (row) => {
    const c = await open(row, { canAct: false });
    expect(buttons(c)).toEqual([]);
    expect(within(c).getByText('Só um administrador pode agir nos reembolsos.')).toBeInTheDocument();
    expect(within(c).queryByTestId('refund-key')).not.toBeInTheDocument();
    expect(c).not.toHaveTextContent('+5583981148861');
    expect(c.querySelector('.refund__todo')).toBeNull();
    // The steps are the same for everyone.
    expect(stepStates(c).length).toBeGreaterThan(2);
  });

  it('which refunds wait for an administrator', () => {
    expect(refundNeedsAction({ status: 'FAILED', mpError: 'x' })).toBe(true);
    expect(refundNeedsAction({ status: 'KEY_RECEIVED', mpError: null })).toBe(true);
    expect(refundNeedsAction({ status: 'PROCESSING', mpError: 'no_answer' })).toBe(true);
    expect(refundNeedsAction({ status: 'PROCESSING', mpError: null })).toBe(false);
    expect(refundNeedsAction({ status: 'AWAITING_KEY', mpError: 'cannot_refund_order' })).toBe(false);
    expect(refundNeedsAction({ status: 'DONE', mpError: null })).toBe(false);
    expect(refundNeedsAction({ status: 'CANCELLED', mpError: 'cannot_refund_order' })).toBe(false);
  });
});

// ───────────────────────────── The buttons ─────────────────────────────

describe('acting on a refund', () => {
  /** The list answers with `rows[0]` until an action succeeds, then with the next one. */
  const start = (rows: PanelRefund[], actions: Record<string, Entry>) => {
    let at = 0;
    const wrapped: Record<string, (call: Call) => Promise<Answer>> = {};
    for (const [key, entry] of Object.entries(actions)) {
      wrapped[key] = async (call: Call) => {
        const answer = typeof entry === 'function' ? await entry(call) : entry;
        if ((answer.status ?? 200) < 400) at = Math.min(at + 1, rows.length - 1);
        return answer;
      };
    }
    const calls = stubApi({ members: members(), refunds: () => refunds([rows[at]!]), ...wrapped });
    panel('refunds');
    const sent = (action: string) => calls.filter((c) => c.url === `/api/v1/admin/${action}`);
    return { calls, sent };
  };
  const ok = (row: PanelRefund): Answer => ({ body: { refund: row } });
  const click = (name: string) => userEvent.click(within(card()).getByRole('button', { name }));

  it('"check" asks Mercado Pago and says when it is still not confirmed', async () => {
    const { sent } = start([refund()], { 'refund-check': ok(refund()) });
    await screen.findByTestId('refund-card');
    await click('Verificar no Mercado Pago');
    expect(await within(card()).findByRole('status')).toHaveTextContent('O Mercado Pago ainda não confirmou.');
    expect(sent('refund-check')).toEqual([{ url: '/api/v1/admin/refund-check', method: 'POST', authorization: 'Bearer access-token-1', body: { eventSlug: '2027', refundId: 'ref-1' } }]);
  });

  it('"check" that finds the refund done shows it as done', async () => {
    const done = refund({ status: 'DONE', doneAt: '2026-12-15T12:05:00.000Z' });
    start([refund({ mpError: 'no_answer' }), done], { 'refund-check': ok(done) });
    await screen.findByTestId('refund-card');
    await click('Verificar no Mercado Pago');
    // Done refunds leave the "in progress" list.
    expect(await screen.findByTestId('refunds-empty')).toHaveTextContent('Nenhum reembolso em andamento.');
    expect(screen.getByTestId('refunds-counts')).toHaveTextContent('1 concluídos');
  });

  it.each([
    ['Tentar de novo', FAILED],
    ['Enviar o pedido de novo', refund({ mpError: 'no_answer' })],
  ])('"%s" asks Mercado Pago again', async (name, row) => {
    const done = refund({ status: 'DONE' });
    const { sent } = start([row, done], { 'refund-retry': ok(done) });
    await screen.findByTestId('refund-card');
    await click(name);
    await screen.findByTestId('refunds-empty');
    expect(sent('refund-retry').map((c) => c.body)).toEqual([{ eventSlug: '2027', refundId: 'ref-1' }]);
  });

  it('a second refusal on "try again" shows the refund as refused again', async () => {
    const { sent } = start([FAILED, { ...FAILED, attempts: 2, mpError: 'refund_amount_exceeds' }], { 'refund-retry': ok({ ...FAILED, attempts: 2, mpError: 'refund_amount_exceeds' }) });
    await screen.findByTestId('refund-card');
    await click('Tentar de novo');
    await waitFor(() => expect(within(card()).getByTestId('refund-refusal')).toHaveTextContent('código refund_amount_exceeds'));
    expect(sent('refund-retry')).toHaveLength(1);
  });

  it('"pay back by Pix" explains what happens and asks before doing it', async () => {
    const { sent } = start([FAILED, AWAITING], { 'refund-switch': ok(AWAITING) });
    await screen.findByTestId('refund-card');
    await click('Devolver por Pix');
    const form = within(card()).getByTestId('refund-form-switch');
    expect(form).toHaveTextContent('Maria Clara de Souza receberá um e-mail pedindo uma chave Pix. Depois, um administrador faz o Pix pela conta da organização e marca o reembolso como pago.');
    expect(sent('refund-switch')).toEqual([]);
    await userEvent.click(within(form).getByRole('button', { name: 'Voltar' }));
    expect(within(card()).queryByTestId('refund-form-switch')).not.toBeInTheDocument();
    expect(sent('refund-switch')).toEqual([]);

    await click('Devolver por Pix');
    await click('Pedir a chave Pix');
    await waitFor(() => expect(within(card()).getByTestId('refund-status')).toHaveTextContent('Aguardando a chave Pix'));
    expect(sent('refund-switch').map((c) => c.body)).toEqual([{ eventSlug: '2027', refundId: 'ref-1' }]);
  });

  it('"send the key request again" says the e-mail went', async () => {
    const { sent } = start([AWAITING], { 'refund-key-request': ok(AWAITING) });
    await screen.findByTestId('refund-card');
    await click('Reenviar o pedido da chave');
    expect(await within(card()).findByRole('status')).toHaveTextContent('E-mail reenviado.');
    expect(sent('refund-key-request').map((c) => c.body)).toEqual([{ eventSlug: '2027', refundId: 'ref-1' }]);
  });

  it('"type the key" sends the type and the key', async () => {
    const { sent } = start([AWAITING, WITH_KEY], { 'refund-key-set': ok(WITH_KEY) });
    await screen.findByTestId('refund-card');
    await click('Informar a chave');
    const form = within(card()).getByTestId('refund-form-key');
    expect(within(form).getAllByRole('option').map((o) => o.textContent)).toEqual(['CPF', 'e-mail', 'celular', 'chave aleatória']);
    await userEvent.selectOptions(within(form).getByLabelText('Tipo de chave'), 'celular');
    await userEvent.type(within(form).getByLabelText('Chave Pix'), '(83) 98114-8861');
    await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(within(card()).getByTestId('refund-key')).toHaveTextContent('+5583981148861'));
    expect(sent('refund-key-set').map((c) => c.body)).toEqual([{ eventSlug: '2027', refundId: 'ref-1', type: 'PHONE', key: '(83) 98114-8861' }]);
  });

  it('a key that is not one keeps the form open, with what was typed and the reason', async () => {
    start([AWAITING], { 'refund-key-set': { status: 400, body: { error: 'invalid_pix_key' } } });
    await screen.findByTestId('refund-card');
    await click('Informar a chave');
    await userEvent.type(within(card()).getByLabelText('Chave Pix'), '123');
    await click('Salvar');
    expect(await within(card()).findByRole('alert')).toHaveTextContent('Chave Pix inválida. Confira o tipo e a chave.');
    expect(within(card()).getByLabelText('Chave Pix')).toHaveValue('123');
  });

  it('"mark as paid" warns, asks when and how, and closes the refund', async () => {
    const done: PanelRefund = { ...WITH_KEY, status: 'DONE', pixKey: null, doneBy: 'Najara Escarião', doneAt: '2026-12-16T12:00:00.000Z', doneNote: 'Pix feito em 16/12' };
    const { sent } = start([WITH_KEY, done], { 'refund-paid': ok(done) });
    await screen.findByTestId('refund-card');
    await click('Marcar como pago');
    const form = within(card()).getByTestId('refund-form-paid');
    expect(form).toHaveTextContent(/Confirme só depois de transferir R\$\s70,00 para Maria Clara de Souza\. A inscrição passa a Reembolsada, a pessoa é avisada e isso não pode ser desfeito\./);
    await userEvent.type(within(form).getByLabelText('Quando e como o Pix foi feito'), 'Pix feito em 16/12');
    await userEvent.click(within(form).getByRole('button', { name: 'Confirmar que o Pix foi feito' }));
    await screen.findByTestId('refunds-empty');
    expect(sent('refund-paid').map((c) => c.body)).toEqual([{ eventSlug: '2027', refundId: 'ref-1', note: 'Pix feito em 16/12' }]);
  });

  it('"mark as paid" without a note says what is missing and changes nothing', async () => {
    const { sent } = start([WITH_KEY], { 'refund-paid': { status: 400, body: { error: 'reason_required' } } });
    await screen.findByTestId('refund-card');
    await click('Marcar como pago');
    await click('Confirmar que o Pix foi feito');
    expect(await within(card()).findByRole('alert')).toBeInTheDocument();
    expect(within(card()).getByTestId('refund-status')).toHaveTextContent('Chave recebida: fazer o Pix');
    expect(sent('refund-paid')).toHaveLength(1);
  });

  it.each([FAILED, AWAITING, WITH_KEY])('"cancel" ($status) asks for the reason and cancels', async (row) => {
    const cancelled: PanelRefund = { ...row, status: 'CANCELLED', pixKey: null, cancelledBy: 'Najara Escarião', cancelledAt: '2026-12-15T15:00:00.000Z', cancelReason: 'pedido feito por engano' };
    const { sent } = start([row, cancelled], { 'refund-cancel': ok(cancelled) });
    await screen.findByTestId('refund-card');
    await click('Cancelar o pedido');
    const form = within(card()).getByTestId('refund-form-cancel');
    await userEvent.type(within(form).getByLabelText('Motivo do cancelamento'), 'pedido feito por engano');
    await userEvent.click(within(form).getByRole('button', { name: 'Cancelar o pedido de reembolso' }));
    await screen.findByTestId('refunds-empty');
    expect(sent('refund-cancel').map((c) => c.body)).toEqual([{ eventSlug: '2027', refundId: 'ref-1', reason: 'pedido feito por engano' }]);
  });

  it('when someone else moved the refund first, it says so and shows where it stands now', async () => {
    const done: PanelRefund = { ...WITH_KEY, status: 'DONE', pixKey: null, doneBy: 'Rodrigo Dono', doneAt: '2026-12-16T12:00:00.000Z', doneNote: 'Pix feito' };
    let moved = false;
    stubApi({
      members: members(),
      refunds: () => refunds([moved ? done : WITH_KEY]),
      'refund-cancel': () => {
        moved = true;
        return { status: 409, body: { error: 'wrong_step' } };
      },
    });
    panel('refunds');
    await screen.findByTestId('refund-card');
    await click('Cancelar o pedido');
    await userEvent.type(within(card()).getByLabelText('Motivo do cancelamento'), 'a pessoa desistiu');
    await click('Cancelar o pedido de reembolso');
    // It is no longer in progress: the list was read again.
    expect(await screen.findByTestId('refunds-empty')).toBeInTheDocument();
    expect(screen.getByTestId('refunds-counts')).toHaveTextContent('1 concluídos');
  });

  it('shows "Processando…" and locks the buttons while the server works (#278)', async () => {
    let release: (answer: Answer) => void = () => undefined;
    const { sent } = start([refund()], { 'refund-check': () => new Promise<Answer>((resolve) => (release = resolve)) });
    await screen.findByTestId('refund-card');
    await click('Verificar no Mercado Pago');
    expect(await within(card()).findByTestId('processing')).toHaveTextContent('Processando…');
    expect(within(card()).getByRole('button', { name: 'Verificar no Mercado Pago' })).toBeDisabled();
    // A second click while it works sends nothing.
    await userEvent.click(within(card()).getByRole('button', { name: 'Verificar no Mercado Pago' }));
    expect(sent('refund-check')).toHaveLength(1);
    release(ok(refund()));
    await waitFor(() => expect(within(card()).queryByTestId('processing')).not.toBeInTheDocument());
    expect(within(card()).getByRole('button', { name: 'Verificar no Mercado Pago' })).toBeEnabled();
  });

  it.each([
    ['mercado_pago_unavailable', 503, 'O Mercado Pago não respondeu. Tente de novo em instantes.'],
    ['already_refunded', 409, 'Este pagamento já foi reembolsado.'],
    ['admin_only', 403, 'Só um administrador pode fazer isso.'],
    ['refund_not_found', 404, 'Reembolso não encontrado.'],
    ['payment_update_failed', 502, 'Não foi possível registrar o reembolso. Tente de novo.'],
    ['server_error', 500, 'Algo deu errado. Tente de novo em instantes.'],
  ])('a refusal of the server (%s) is said in words', async (error, status, text) => {
    start([FAILED], { 'refund-retry': { status, body: { error } } });
    await screen.findByTestId('refund-card');
    await click('Tentar de novo');
    expect(await within(card()).findByRole('alert')).toHaveTextContent(text);
  });
});

// ───────────────────────────── Starting one, from the registration ─────────────────────────────

describe('"Reembolsar" on a paid registration', () => {
  const open = (row: PanelRegistration, more: Record<string, Entry> = {}, role: 'ADMIN' | 'ORGANIZER' = 'ADMIN') => {
    const calls = stubApi({ members: members(role), registrations: registrations([row], role), duplicates: { body: { pairs: [] } }, refunds: refunds([]), ...more });
    panel('registrations');
    return calls;
  };

  it('asks for the reason, warns that it cannot be undone, and leads to the Reembolsos tab', async () => {
    const calls = open(registration(), { 'refund-start': { status: 201, body: { refund: refund({ status: 'DONE' }) } } });
    const row = await screen.findByTestId('registration-row');
    await userEvent.click(within(row).getByRole('button', { name: 'Reembolsar' }));
    const form = within(row).getByTestId('refund-start-form');
    expect(form).toHaveTextContent(/Reembolsar R\$\s70,00, pago com cartão/);
    expect(form).toHaveTextContent(/O Mercado Pago devolve R\$\s70,00 à pessoa e a inscrição passa a Reembolsada\. Isso não pode ser desfeito\./);
    // A card payment only goes back through Mercado Pago: there is nothing to choose.
    expect(within(form).queryByRole('radio')).not.toBeInTheDocument();
    await userEvent.type(within(form).getByLabelText('Motivo'), 'não poderá participar');
    await userEvent.click(within(form).getByRole('button', { name: 'Confirmar reembolso' }));
    expect(await screen.findByTestId('where')).toHaveTextContent('/2027/painel/reembolsos');
    expect(calls.filter((c) => c.url.endsWith('/refund-start'))).toEqual([
      { url: '/api/v1/admin/refund-start', method: 'POST', authorization: 'Bearer access-token-1', body: { eventSlug: '2027', id: 'reg-1', reason: 'não poderá participar', route: 'MERCADO_PAGO' } },
    ]);
  });

  it('a refusal of Mercado Pago also leads to the tab, where the next step is', async () => {
    open(registration(), { 'refund-start': { status: 201, body: { refund: FAILED } } });
    const row = await screen.findByTestId('registration-row');
    await userEvent.click(within(row).getByRole('button', { name: 'Reembolsar' }));
    await userEvent.type(within(row).getByLabelText('Motivo'), 'não poderá participar');
    await userEvent.click(within(row).getByRole('button', { name: 'Confirmar reembolso' }));
    expect(await screen.findByTestId('where')).toHaveTextContent('/2027/painel/reembolsos');
  });

  it('a boleto lets the administrator choose a Pix transfer, and says what that means', async () => {
    const calls = open(registration({ paidWith: 'boleto' }), { 'refund-start': { status: 201, body: { refund: AWAITING } } });
    const row = await screen.findByTestId('registration-row');
    await userEvent.click(within(row).getByRole('button', { name: 'Reembolsar' }));
    const form = within(row).getByTestId('refund-start-form');
    expect(form).toHaveTextContent('pago com boleto');
    const [mercadoPago, pix] = within(form).getAllByRole('radio');
    expect(mercadoPago).toBeChecked();
    expect(within(form).getByText('Pelo Mercado Pago: o valor fica na conta do Mercado Pago da pessoa')).toBeInTheDocument();
    await userEvent.click(pix!);
    expect(form).toHaveTextContent('A pessoa recebe um e-mail pedindo a chave Pix. A inscrição só passa a Reembolsada depois que o Pix for marcado como pago.');
    expect(form).not.toHaveTextContent('Isso não pode ser desfeito');
    await userEvent.type(within(form).getByLabelText('Motivo'), 'pagou em duplicidade');
    await userEvent.click(within(form).getByRole('button', { name: 'Confirmar reembolso' }));
    await screen.findByTestId('where');
    expect(calls.find((c) => c.url.endsWith('/refund-start'))!.body).toEqual({ eventSlug: '2027', id: 'reg-1', reason: 'pagou em duplicidade', route: 'PIX_TRANSFER' });
  });

  it.each([
    ['reason_required', 400],
    ['refund_exists', 409, 'Esta inscrição já tem um reembolso em andamento. Veja a aba Reembolsos.'],
    ['nothing_to_refund', 409, 'Esta inscrição não tem pagamento a reembolsar.'],
    ['mercado_pago_unavailable', 503, 'O Mercado Pago não respondeu. Tente de novo em instantes.'],
    ['route_not_allowed', 400, 'Esse meio de devolução não vale para este pagamento.'],
  ] as const)('a refusal (%s) stays on the form, with the reason typed', async (error, status, text?: string) => {
    open(registration(), { 'refund-start': { status, body: { error } } });
    const row = await screen.findByTestId('registration-row');
    await userEvent.click(within(row).getByRole('button', { name: 'Reembolsar' }));
    await userEvent.type(within(row).getByLabelText('Motivo'), 'abc');
    await userEvent.click(within(row).getByRole('button', { name: 'Confirmar reembolso' }));
    const alert = await within(row).findByRole('alert');
    if (text) expect(alert).toHaveTextContent(text);
    expect(within(row).getByLabelText('Motivo')).toHaveValue('abc');
    expect(screen.queryByTestId('where')).not.toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Confirmar reembolso' })).toBeEnabled();
  });

  it('"Cancelar" closes the form without asking anything of the server', async () => {
    const calls = open(registration());
    const row = await screen.findByTestId('registration-row');
    await userEvent.click(within(row).getByRole('button', { name: 'Reembolsar' }));
    await userEvent.click(within(row).getByRole('button', { name: 'Cancelar' }));
    expect(within(row).queryByTestId('refund-start-form')).not.toBeInTheDocument();
    expect(calls.some((c) => c.url.endsWith('/refund-start'))).toBe(false);
  });

  it.each([
    ['not paid', registration({ state: 'UNPAID', payment: 'UNPAID', paidCents: null, canRefund: false })],
    ['already refunded', registration({ state: 'REFUNDED', payment: 'REFUNDED', paidCents: null, canRefund: false, refund: { id: 'ref-1', status: 'DONE', route: 'MERCADO_PAGO' } })],
    ['with a refund in progress', registration({ canRefund: false, refund: { id: 'ref-1', status: 'FAILED', route: 'MERCADO_PAGO' } })],
  ])('is not offered for a registration %s', async (_name, row) => {
    open(row);
    const line = await screen.findByTestId('registration-row');
    expect(within(line).queryByRole('button', { name: 'Reembolsar' })).not.toBeInTheDocument();
  });

  it('a refund in progress is linked from the registration, for organisers too; a finished one is not', async () => {
    const first = (() => {
      open(registration({ canRefund: false, refund: { id: 'ref-1', status: 'AWAITING_KEY', route: 'PIX_TRANSFER' } }), {}, 'ORGANIZER');
      return screen;
    })();
    const note = await first.findByTestId('refund-open-note');
    expect(within(note).getByRole('link', { name: 'Reembolso em andamento' })).toHaveAttribute('href', '/2027/painel/reembolsos');
    expect(first.queryByRole('button', { name: 'Reembolsar' })).not.toBeInTheDocument();
  });

  it('a finished refund shows the registration as refunded, with no link and no reminder', async () => {
    open(registration({ state: 'REFUNDED', payment: 'REFUNDED', paidCents: null, canRefund: false, refund: { id: 'ref-1', status: 'DONE', route: 'MERCADO_PAGO' } }));
    const row = await screen.findByTestId('registration-row');
    expect(within(row).getAllByText('Reembolsada').length).toBeGreaterThan(0);
    expect(within(row).queryByTestId('refund-open-note')).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /lembrete/i })).not.toBeInTheDocument();
  });
});

// ───────────────────────────── Minha área and notices ─────────────────────────────

describe('the person refunded', () => {
  it('sees "Inscrição reembolsada" in Minha área, with the payment and no pay button', async () => {
    stubApi({
      me: {
        body: {
          panels: { platformAdmin: false, slugs: [] },
          user: { email: 'maria@ufcg.edu.br', fullName: 'Maria Clara', cpf: '52998224725', passport: null, country: 'BR', institution: null, documentLocked: true },
          registrations: [{ id: 'reg-1', eventSlug: '2027', eventName: 'II SIEAmB', category: 'ESTUDANTE_POS', modality: 'ONLINE', createdAt: '2026-11-10T12:00:00.000Z', form: {}, differences: [], state: 'REFUNDED', amountCents: 7000, payToken: null, paymentId: 'pay-1' }],
          suggestions: [],
        },
      },
    });
    mount('/2027/minha-area', <MyAreaPage />);
    const registrationCard = await screen.findByTestId('registration-card');
    expect(registrationCard).toHaveTextContent('Inscrição reembolsada');
    expect(registrationCard).toHaveTextContent(/O pagamento foi reembolsado e a inscrição nesta edição foi cancelada\. R\$\s70,00\./);
    expect(within(registrationCard).queryByRole('link', { name: /Pagar/ })).not.toBeInTheDocument();
    const links = within(registrationCard).getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(links).toEqual(['/2027/inscricoes/pagamento?p=pay-1']);
  });

  it('notices lead the organisers to the tab and the person to Minha área', () => {
    const notice = (kind: string) => ({ id: 'n1', kind, data: {}, eventSlug: '2027', readAt: null, createdAt: '2026-12-15T12:00:00.000Z' });
    for (const kind of ['started', 'noAnswer', 'done', 'failed', 'keyRequested', 'keyReceived', 'paid', 'cancelled']) {
      expect(noticeLink(notice(`organiser.refund.${kind}`))).toBe('/2027/painel/reembolsos');
    }
    for (const kind of ['done', 'keyRequest', 'keyReceived', 'paid', 'cancelled']) {
      expect(noticeLink(notice(`refund.${kind}`))).toBe('/2027/minha-area');
    }
  });
});

// ───────────────────────────── The form of the Pix key ─────────────────────────────

describe('the form where the person gives the Pix key', () => {
  const TOKEN = '11111111-1111-4111-8111-111111111111';
  const waiting = { eventName: 'II SIEAmB', firstName: 'Maria', amountCents: 7000, received: false };
  const open = (answers: Record<string, Entry>, query = `?t=${TOKEN}`) => {
    const calls = stubApi(answers);
    // Nobody is logged in: the link is all it takes.
    mount(`/2027/reembolso/chave${query}`, <RefundKeyPage />, auth({ accessToken: null, email: null }));
    return calls;
  };

  it('says who, how much and what for, and sends the key with the link, without any login', async () => {
    let received = false;
    const calls = open({
      'refund-key': () => {
        const answer = { body: { ...waiting, received } };
        received = true;
        return answer;
      },
    });
    expect(await screen.findByTestId('refund-key-intro')).toHaveTextContent(/Maria, a organização do II SIEAmB vai devolver R\$\s70,00 da sua inscrição por transferência Pix\. Informe a chave para receber\./);
    expect(calls[0]).toEqual({ url: `/api/v1/admin/refund-key?token=${TOKEN}`, method: 'GET', body: null, authorization: null });
    expect(screen.getByText('Use uma chave de uma conta em seu nome.')).toBeInTheDocument();
    expect(screen.getByText('A chave é usada apenas neste reembolso e é apagada depois do pagamento.')).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText('Tipo de chave'), 'Celular');
    expect(screen.getByText('Celular com DDD, por exemplo (83) 99999-9999.')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Chave Pix'), '(83) 98114-8861');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar chave' }));

    const done = await screen.findByTestId('refund-key-received');
    expect(done).toHaveTextContent('Chave recebida');
    expect(done).toHaveTextContent('A organização fará a transferência, e você receberá um e-mail quando ela for feita.');
    expect(screen.queryByTestId('refund-key-form')).not.toBeInTheDocument();
    expect(calls[1]).toEqual({ url: '/api/v1/admin/refund-key', method: 'POST', authorization: null, body: { token: TOKEN, type: 'PHONE', key: '(83) 98114-8861' } });
    // The key is never shown back.
    expect(document.body).not.toHaveTextContent('98114');
  });

  it('each kind of key has its own hint and keyboard', async () => {
    open({ 'refund-key': { body: waiting } });
    await screen.findByTestId('refund-key-form');
    const input = () => screen.getByLabelText('Chave Pix');
    expect(screen.getByRole('combobox', { name: 'Tipo de chave' })).toHaveValue('CPF');
    expect(input()).toHaveAttribute('inputmode', 'numeric');
    expect(screen.getByText('Os 11 dígitos do CPF.')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Tipo de chave'), 'E-mail');
    expect(input()).toHaveAttribute('type', 'email');
    expect(screen.getByText('O e-mail cadastrado como chave.')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Tipo de chave'), 'Chave aleatória');
    expect(input()).toHaveAttribute('type', 'text');
    expect(screen.getByText('A chave gerada pelo banco, com letras, números e hifens.')).toBeInTheDocument();
    expect(input()).toHaveAccessibleDescription('A chave gerada pelo banco, com letras, números e hifens.');
  });

  it('an empty key is refused on the spot, without a call', async () => {
    const calls = open({ 'refund-key': { body: waiting } });
    await screen.findByTestId('refund-key-form');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar chave' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Chave inválida. Confira o tipo e a chave.');
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
    await userEvent.type(screen.getByLabelText('Chave Pix'), '   ');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar chave' }));
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  it('a key the server refuses stays on the form to be corrected', async () => {
    let posts = 0;
    open({
      'refund-key': (call) => {
        if (call.method === 'GET') return { body: waiting };
        posts += 1;
        return posts === 1 ? { status: 400, body: { error: 'invalid_pix_key' } } : { body: { ...waiting, received: true } };
      },
    });
    await screen.findByTestId('refund-key-form');
    await userEvent.type(screen.getByLabelText('Chave Pix'), '111.111.111-11');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar chave' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Chave inválida. Confira o tipo e a chave.');
    expect(screen.getByLabelText('Chave Pix')).toHaveValue('111.111.111-11');
    expect(screen.getByLabelText('Chave Pix')).toHaveAttribute('aria-invalid', 'true');
    await userEvent.clear(screen.getByLabelText('Chave Pix'));
    await userEvent.type(screen.getByLabelText('Chave Pix'), '529.982.247-25');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar chave' }));
    expect(await screen.findByTestId('refund-key-received')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('someone who already gave the key is told so, and can correct it', async () => {
    const calls = open({ 'refund-key': { body: { ...waiting, received: true } } });
    const notice = await screen.findByTestId('refund-key-received');
    expect(notice).toHaveTextContent('Já recebemos sua chave');
    expect(screen.queryByTestId('refund-key-form')).not.toBeInTheDocument();
    await userEvent.click(within(notice).getByRole('button', { name: 'Corrigir a chave' }));
    expect(screen.getByTestId('refund-key-form')).toBeInTheDocument();
    // Changing their mind leaves the key that was there.
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.getByTestId('refund-key-received')).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);

    await userEvent.click(screen.getByRole('button', { name: 'Corrigir a chave' }));
    await userEvent.selectOptions(screen.getByLabelText('Tipo de chave'), 'E-mail');
    await userEvent.type(screen.getByLabelText('Chave Pix'), 'maria@ufcg.edu.br');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar chave' }));
    expect(await screen.findByText('Chave recebida')).toBeInTheDocument();
    expect(calls.at(-1)!.body).toEqual({ token: TOKEN, type: 'EMAIL', key: 'maria@ufcg.edu.br' });
  });

  it.each([
    ['no token in the address', {}, ''],
    ['a link the server does not know', { 'refund-key': { status: 404, body: { error: 'refund_not_found' } } }, `?t=${TOKEN}`],
  ])('%s: says the link is not valid, with no form', async (_name, answers, query) => {
    const calls = open(answers as Record<string, Answer>, query);
    expect(await screen.findByTestId('refund-key-problem')).toHaveTextContent('Este link não é mais válido. O reembolso pode já ter sido pago ou cancelado.');
    expect(screen.queryByTestId('refund-key-form')).not.toBeInTheDocument();
    if (!query) expect(calls).toEqual([]);
  });

  it('a link that stopped working while the page was open: the form goes away', async () => {
    open({ 'refund-key': (call) => (call.method === 'GET' ? { body: waiting } : { status: 404, body: { error: 'refund_not_found' } }) });
    await screen.findByTestId('refund-key-form');
    await userEvent.type(screen.getByLabelText('Chave Pix'), '52998224725');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar chave' }));
    expect(await screen.findByTestId('refund-key-problem')).toHaveTextContent('Este link não é mais válido.');
    expect(screen.queryByTestId('refund-key-form')).not.toBeInTheDocument();
  });

  it.each([
    ['the server fails', { status: 500, body: { error: 'server_error' } }],
    ['the area is switched off on the server', { status: 503, body: { error: 'admin_unavailable' } }],
  ])('when %s it says to try again, not that the link is bad', async (_name, answer) => {
    open({ 'refund-key': answer });
    expect(await screen.findByTestId('refund-key-problem')).toHaveTextContent('Não foi possível concluir. Tente de novo em instantes.');
  });

  it('a failure while sending keeps the form and what was typed', async () => {
    open({ 'refund-key': (call) => (call.method === 'GET' ? { body: waiting } : { status: 500, body: { error: 'server_error' } }) });
    await screen.findByTestId('refund-key-form');
    await userEvent.type(screen.getByLabelText('Chave Pix'), '52998224725');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar chave' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível concluir. Tente de novo em instantes.');
    expect(screen.getByLabelText('Chave Pix')).toHaveValue('52998224725');
    expect(screen.getByRole('button', { name: 'Enviar chave' })).toBeEnabled();
  });

  it('shows "Processando…" and takes one click while it sends (#278)', async () => {
    let release: (answer: Answer) => void = () => undefined;
    const calls = open({ 'refund-key': (call) => (call.method === 'GET' ? { body: waiting } : new Promise<Answer>((resolve) => (release = resolve))) });
    await screen.findByTestId('refund-key-form');
    await userEvent.type(screen.getByLabelText('Chave Pix'), '52998224725');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar chave' }));
    expect(await screen.findByTestId('processing')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enviar chave' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Enviar chave' }));
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    release({ body: { ...waiting, received: true } });
    expect(await screen.findByTestId('refund-key-received')).toBeInTheDocument();
  });
});
