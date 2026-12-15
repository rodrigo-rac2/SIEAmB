import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Loading } from '../../components/shared/Loading';
import { Processing } from '../../components/shared/Processing';
import { useLocale } from '../../hooks/useLocale';
import {
  PIX_KEY_TYPES,
  cancelRefund,
  checkRefund,
  fetchRefunds,
  markRefundPaid,
  refundNeedsAction,
  requestRefundKey,
  retryRefund,
  setRefundKey,
  switchRefundToPix,
  type PanelRefund,
  type PixKeyType,
} from '../../services/admin';
import { Problem, day, money, useLoad, type TabProps } from './shared';

// The refunds of the edition (ADR-013), each one with its steps: what was done, where it
// stands, and what the person looking has to do next. Anyone with a role sees the list;
// only an administrator gets the buttons and the Pix key.

type StepState = 'done' | 'current' | 'failed' | 'todo';
interface Step {
  key: 'asked' | 'seen' | 'mercadoPago' | 'refused' | 'keyAsked' | 'keyReceived' | 'pix' | 'closed' | 'cancelled';
  state: StepState;
}

/** The steps of a refund, in order, with where each one stands. */
export function stepsOf(refund: PanelRefund): Step[] {
  const { status } = refund;
  const done = status === 'DONE';
  const cancelled: Step[] = status === 'CANCELLED' ? [{ key: 'cancelled', state: 'failed' }] : [];
  if (!refund.askedInPanel) {
    return [
      { key: 'seen', state: 'done' },
      { key: 'closed', state: 'done' },
    ];
  }
  if (refund.route === 'MERCADO_PAGO') {
    const mercadoPago: StepState = done ? 'done' : status === 'PROCESSING' ? 'current' : status === 'FAILED' || refund.attempts > 0 ? 'failed' : 'todo';
    return [{ key: 'asked', state: 'done' }, { key: mercadoPago === 'failed' ? 'refused' : 'mercadoPago', state: mercadoPago }, ...cancelled, { key: 'closed', state: done ? 'done' : 'todo' }];
  }
  const hasKey = status === 'KEY_RECEIVED' || done || (status === 'CANCELLED' && refund.keyGivenAt !== null);
  return [
    { key: 'asked', state: 'done' },
    // It came here after Mercado Pago refused, or straight away for a boleto.
    ...(refund.attempts > 0 ? [{ key: 'refused', state: 'failed' } as Step] : []),
    { key: 'keyAsked', state: 'done' },
    { key: 'keyReceived', state: hasKey ? 'done' : status === 'AWAITING_KEY' ? 'current' : 'todo' },
    { key: 'pix', state: done ? 'done' : status === 'KEY_RECEIVED' ? 'current' : 'todo' },
    ...cancelled,
    { key: 'closed', state: done ? 'done' : 'todo' },
  ];
}

/** Mercado Pago's codes that have a text of their own; the others get the general one, with the code. */
const KNOWN_REFUSALS = ['cannot_refund_order', 'refund_amount_exceeds', 'order_not_found', 'transaction_not_found', 'invalid_credentials', 'forbidden'];

type Mode = 'cancel' | 'key' | 'paid' | 'switch' | null;

function RefundCard({ refund, canAct, mercadoPago, token, slug, message, onDone }: TabProps & { refund: PanelRefund; canAct: boolean; mercadoPago: boolean; onDone: () => Promise<void> }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const [mode, setMode] = useState<Mode>(null);
  const [text, setText] = useState('');
  const [keyType, setKeyType] = useState<PixKeyType>('CPF');
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const amount = money(refund.amountCents, locale);
  const { status } = refund;
  const noAnswer = status === 'PROCESSING' && refund.mpError === 'no_answer';

  const run = async (work: () => Promise<{ refund: PanelRefund }>, said?: (after: PanelRefund) => string | null) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const answer = await work();
      setMode(null);
      setText('');
      setNote(said?.(answer.refund) ?? null);
      await onDone();
    } catch (err) {
      setError(message(err));
      // Someone else may have moved it meanwhile: show where it stands now.
      await onDone();
    }
    setBusy(false);
  };
  const open = (next: Mode) => {
    setMode(next);
    setText('');
    setError(null);
    setNote(null);
  };

  const nowKey =
    status === 'PROCESSING'
      ? noAnswer
        ? 'noAnswer'
        : 'processing'
      : status === 'DONE'
        ? !refund.askedInPanel
          ? 'doneOutside'
          : refund.route === 'PIX_TRANSFER'
            ? 'donePix'
            : 'doneMercadoPago'
        : status === 'FAILED'
          ? 'failed'
          : status === 'AWAITING_KEY'
            ? 'awaitingKey'
            : status === 'KEY_RECEIVED'
              ? 'keyReceived'
              : 'cancelled';
  const refusal = refund.mpError && refund.mpError !== 'no_answer' ? refund.mpError : null;
  const id = `refund-${refund.id}`;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (mode === 'cancel') void run(() => cancelRefund(token, slug, refund.id, text));
    else if (mode === 'paid') void run(() => markRefundPaid(token, slug, refund.id, text));
    else if (mode === 'key') void run(() => setRefundKey(token, slug, refund.id, keyType, text));
    else if (mode === 'switch') void run(() => switchRefundToPix(token, slug, refund.id));
  };

  return (
    <article className="account__card refund" data-testid="refund-card" data-status={status} aria-labelledby={`${id}-name`}>
      <header className="refund__head">
        <h3 id={`${id}-name`}>{refund.fullName}</h3>
        <span className={`account__state account__state--${status === 'DONE' ? 'PAID' : 'PENDING'}`} data-testid="refund-status">
          {t(`panel.refunds.status.${status}`)}
        </span>
      </header>
      <p className="panel__meta">
        {refund.email}
        {' · '}
        {t('panel.refunds.summary', {
          amount,
          how: t(`panel.refunds.paidWith.${refund.paidWith ?? 'other'}`),
          date: refund.paidAt ? day(refund.paidAt, locale) : '—',
        })}
        {' · '}
        {t(`panel.refunds.route.${refund.route}`)}
      </p>
      <p className="panel__meta">
        {refund.askedInPanel
          ? t('panel.refunds.asked', { by: refund.requestedBy ?? '—', date: day(refund.createdAt, locale), reason: refund.reason })
          : t('panel.refunds.askedOutside', { date: day(refund.createdAt, locale) })}
      </p>

      <h4>{t('panel.refunds.stepsTitle')}</h4>
      <ol className="refund__steps" data-testid="refund-steps">
        {stepsOf(refund).map((step) => (
          <li key={step.key} data-state={step.state} data-step={step.key} aria-current={step.state === 'current' ? 'step' : undefined}>
            <span className="refund__mark" aria-hidden="true" />
            <span>
              {t(`panel.refunds.steps.${step.key}`)}
              {/* A step that failed says so in its own words ("Mercado Pago refused", "Request cancelled"). */}
              {step.state !== 'failed' && <span className="refund__step-state"> ({t(`panel.refunds.stepState.${step.state}`)})</span>}
            </span>
          </li>
        ))}
      </ol>

      <div className={`refund__now${refundNeedsAction(refund) ? ' refund__now--act' : ''}`} data-testid="refund-now">
        <h4>{t('panel.refunds.nowTitle')}</h4>
        <p>{t(`panel.refunds.now.${nowKey}`, { amount, name: refund.fullName })}</p>
        {status === 'FAILED' && refusal && (
          <p data-testid="refund-refusal">
            {t('panel.refunds.refusalLead')} {t(`panel.refunds.refusal.${KNOWN_REFUSALS.includes(refusal) ? refusal : 'other'}`)} {t('panel.refunds.refusalCode', { code: refusal })}
          </p>
        )}
        {status === 'DONE' && refund.route === 'MERCADO_PAGO' && <p>{t(`panel.refunds.where.${refund.paidWith ?? 'other'}`)}</p>}
        {status === 'DONE' && refund.route === 'PIX_TRANSFER' && (
          <p className="panel__meta">{t('panel.refunds.paidBy', { by: refund.doneBy ?? '—', date: refund.doneAt ? day(refund.doneAt, locale) : '—', note: refund.doneNote ?? '' })}</p>
        )}
        {status === 'CANCELLED' && (
          <p className="panel__meta">
            {t('panel.refunds.cancelledBy', { by: refund.cancelledBy ?? '—', date: refund.cancelledAt ? day(refund.cancelledAt, locale) : '—', reason: refund.cancelReason ?? '' })}
          </p>
        )}
        {status === 'KEY_RECEIVED' && canAct && refund.pixKey && (
          <p data-testid="refund-key">
            {t('panel.refunds.keyShown', { type: t(`panel.refunds.keyTypes.${refund.pixKey.type}`) })} <code className="refund__key">{refund.pixKey.value}</code>
            <br />
            <span className="panel__meta">
              {refund.keyGivenBy
                ? t('panel.refunds.keyTypedBy', { by: refund.keyGivenBy, date: refund.keyGivenAt ? day(refund.keyGivenAt, locale) : '—' })
                : t('panel.refunds.keyFromPerson', { date: refund.keyGivenAt ? day(refund.keyGivenAt, locale) : '—' })}
            </span>
          </p>
        )}
        {status === 'KEY_RECEIVED' && canAct && (
          <ol className="refund__todo">
            <li>{t('panel.refunds.todo.pay', { amount })}</li>
            <li>{t('panel.refunds.todo.checkName', { name: refund.fullName })}</li>
            <li>{t('panel.refunds.todo.mark')}</li>
          </ol>
        )}
        {!canAct && status !== 'DONE' && status !== 'CANCELLED' && <p className="panel__meta">{t('panel.refunds.viewOnly')}</p>}

        {canAct && !mode && (
          <span className="panel__row-actions">
            {status === 'PROCESSING' && (
              <button className="account__button" type="button" disabled={busy} onClick={() => void run(() => checkRefund(token, slug, refund.id), (after) => (after.status === 'PROCESSING' ? t('panel.refunds.said.stillWaiting') : null))}>
                {t('panel.refunds.actions.check')}
              </button>
            )}
            {noAnswer && (
              <button className="account__button account__button--quiet" type="button" disabled={busy} onClick={() => void run(() => retryRefund(token, slug, refund.id))}>
                {t('panel.refunds.actions.sendAgain')}
              </button>
            )}
            {status === 'FAILED' && mercadoPago && (
              <button className="account__button" type="button" disabled={busy} onClick={() => void run(() => retryRefund(token, slug, refund.id))}>
                {t('panel.refunds.actions.retry')}
              </button>
            )}
            {status === 'FAILED' && (
              <button className="account__button account__button--quiet" type="button" disabled={busy} onClick={() => open('switch')}>
                {t('panel.refunds.actions.switchToPix')}
              </button>
            )}
            {status === 'AWAITING_KEY' && (
              <button className="account__button account__button--quiet" type="button" disabled={busy} onClick={() => void run(() => requestRefundKey(token, slug, refund.id), () => t('panel.refunds.said.keyAskedAgain'))}>
                {t('panel.refunds.actions.askKeyAgain')}
              </button>
            )}
            {(status === 'AWAITING_KEY' || status === 'KEY_RECEIVED') && (
              <button className="account__button account__button--quiet" type="button" disabled={busy} onClick={() => open('key')}>
                {t(status === 'AWAITING_KEY' ? 'panel.refunds.actions.typeKey' : 'panel.refunds.actions.fixKey')}
              </button>
            )}
            {status === 'KEY_RECEIVED' && (
              <button className="account__button" type="button" disabled={busy} onClick={() => open('paid')}>
                {t('panel.refunds.actions.markPaid')}
              </button>
            )}
            {(status === 'FAILED' || status === 'AWAITING_KEY' || status === 'KEY_RECEIVED') && (
              <button className="account__button account__button--quiet" type="button" disabled={busy} onClick={() => open('cancel')}>
                {t('panel.refunds.actions.cancel')}
              </button>
            )}
            <Processing when={busy} />
          </span>
        )}

        {canAct && mode && (
          <form className="panel__inline" onSubmit={submit} data-testid={`refund-form-${mode}`}>
            {mode === 'switch' && <p>{t('panel.refunds.switchConfirm', { name: refund.fullName })}</p>}
            {mode === 'key' && (
              <label>
                {t('panel.refunds.keyType')}
                <select value={keyType} onChange={(e) => setKeyType(e.target.value as PixKeyType)}>
                  {PIX_KEY_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {t(`panel.refunds.keyTypes.${type}`)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {mode !== 'switch' && (
              <>
                <label htmlFor={`${id}-text`}>{t(mode === 'key' ? 'panel.refunds.key' : mode === 'paid' ? 'panel.refunds.paidNote' : 'panel.refunds.cancelReason')}</label>
                <input id={`${id}-text`} type="text" value={text} onChange={(e) => setText(e.target.value)} maxLength={mode === 'key' ? 100 : 300} autoComplete="off" />
              </>
            )}
            {mode === 'paid' && <p className="panel__meta">{t('panel.refunds.paidWarning', { amount, name: refund.fullName })}</p>}
            <span className="panel__row-actions">
              <button className="account__button" type="submit" disabled={busy}>
                {t(mode === 'cancel' ? 'panel.refunds.actions.cancelYes' : mode === 'paid' ? 'panel.refunds.actions.markPaidYes' : mode === 'switch' ? 'panel.refunds.actions.switchYes' : 'common.save')}
              </button>
              <button className="account__button account__button--quiet" type="button" disabled={busy} onClick={() => open(null)}>
                {t('panel.refunds.actions.back')}
              </button>
              <Processing when={busy} />
            </span>
          </form>
        )}
        {note && (
          <p className="panel__meta" role="status">
            {note}
          </p>
        )}
        <Problem text={error} />
      </div>
    </article>
  );
}

/** Open refunds first, the ones that wait for the person looking at the top; then the closed ones, newest first. */
const ORDER: Record<PanelRefund['status'], number> = { FAILED: 0, KEY_RECEIVED: 0, PROCESSING: 1, AWAITING_KEY: 1, DONE: 2, CANCELLED: 2 };
const rank = (refund: PanelRefund) => (refundNeedsAction(refund) ? 0 : ORDER[refund.status]);

export function RefundsTab({ token, slug, message, onCount }: TabProps & { onCount?: (waiting: number) => void }) {
  const { t } = useTranslation();
  const load = useCallback(() => fetchRefunds(token, slug), [token, slug]);
  const { data, error, reload } = useLoad(load, message);
  const [show, setShow] = useState<'open' | 'all'>('open');

  const waiting = data ? (data.canAct ? data.refunds.filter(refundNeedsAction).length : 0) : null;
  useEffect(() => {
    if (waiting !== null) onCount?.(waiting);
  }, [waiting, onCount]);

  if (!data) return error ? <Problem text={error} /> : <Loading />;
  const sorted = [...data.refunds].sort((a, b) => rank(a) - rank(b) || b.createdAt.localeCompare(a.createdAt));
  const openOnes = sorted.filter((r) => r.status !== 'DONE' && r.status !== 'CANCELLED');
  const rows = show === 'open' ? openOnes : sorted;
  const props = { token, slug, message };

  return (
    <>
      <p>{t('panel.refunds.intro')}</p>
      {!data.mercadoPago && <p className="panel__meta">{t('panel.refunds.noMercadoPago')}</p>}
      <p data-testid="refunds-counts">
        {t('panel.refunds.counts', { open: openOnes.length, waiting: waiting ?? 0, done: data.refunds.filter((r) => r.status === 'DONE').length })}
      </p>
      <div className="panel__filters">
        <label>
          {t('panel.refunds.show')}
          <select value={show} onChange={(e) => setShow(e.target.value as 'open' | 'all')}>
            <option value="open">{t('panel.refunds.showOpen')}</option>
            <option value="all">{t('panel.refunds.showAll')}</option>
          </select>
        </label>
      </div>
      <Problem text={error} />
      {rows.length === 0 && <p data-testid="refunds-empty">{t(show === 'open' && data.refunds.length > 0 ? 'panel.refunds.emptyOpen' : 'panel.refunds.empty')}</p>}
      {rows.map((refund) => (
        <RefundCard key={refund.id} {...props} refund={refund} canAct={data.canAct} mercadoPago={data.mercadoPago} onDone={reload} />
      ))}
    </>
  );
}
