import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { PageHeader } from '../components/shared/PageHeader';
import { Loading } from '../components/shared/Loading';
import { Processing } from '../components/shared/Processing';
import { useEvent } from '../contexts/EventContext';
import { useLocale } from '../hooks/useLocale';
import {
  PIX_KEY_TYPES,
  RefundKeyError,
  fetchRefundKeyForm,
  refundsEnabled,
  sendRefundKey,
  type PixKeyType,
  type RefundKeyErrorCode,
  type RefundKeyForm,
} from '../services/admin';
import { NotFoundPage } from './NotFoundPage';
import '../components/registration/RegistrationForm.css';
import './account/Account.css';

const money = (cents: number, locale: string) =>
  new Intl.NumberFormat(locale, { style: 'currency', currency: 'BRL' }).format(cents / 100);
const code = (err: unknown): RefundKeyErrorCode => (err instanceof RefundKeyError ? err.code : 'generic');

/**
 * `/:event/reembolso/chave?t=<token>`: where someone being refunded by a Pix transfer gives
 * the key to receive it (ADR-013). No login: the link in the e-mail is what it takes, because
 * many registrations have no account. The key is never shown back.
 */
export function RefundKeyPage() {
  const { t } = useTranslation();
  const { event } = useEvent();
  const locale = useLocale();
  const [params] = useSearchParams();
  const token = params.get('t') ?? '';
  const enabled = refundsEnabled();

  const [form, setForm] = useState<RefundKeyForm | null>(null);
  const [problem, setProblem] = useState<RefundKeyErrorCode | null>(token ? null : 'refund_not_found');
  const [type, setType] = useState<PixKeyType>('CPF');
  const [key, setKey] = useState('');
  const [error, setError] = useState<RefundKeyErrorCode | null>(null);
  const [busy, setBusy] = useState(false);
  /** The key was sent in this visit; `correcting` reopens the form over a key that is already there. */
  const [sent, setSent] = useState(false);
  const [correcting, setCorrecting] = useState(false);

  useEffect(() => {
    if (!enabled || !token) return;
    let active = true;
    fetchRefundKeyForm(token)
      .then((answer) => active && setForm(answer))
      .catch((err: unknown) => active && setProblem(code(err)));
    return () => {
      active = false;
    };
  }, [enabled, token]);

  if (!enabled) return <NotFoundPage />;
  if (!event) return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!key.trim()) {
      setError('invalid_pix_key');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setForm(await sendRefundKey(token, type, key));
      setSent(true);
      setCorrecting(false);
      setKey('');
    } catch (err) {
      // A link that stopped working while the page was open is the whole page's problem.
      if (code(err) === 'refund_not_found') setProblem('refund_not_found');
      else setError(code(err));
    }
    setBusy(false);
  };

  const showForm = form && (!form.received || correcting);
  return (
    <>
      <PageHeader title={t('refundKey.title')} />
      <section className="section">
        <div className="container account">
          {problem && (
            <div className="account__notice" role="alert" data-testid="refund-key-problem">
              <p>{t(`refundKey.errors.${problem === 'invalid_pix_key' ? 'generic' : problem}`)}</p>
            </div>
          )}
          {!problem && !form && <Loading />}
          {!problem && form && (
            <>
              <p data-testid="refund-key-intro">{t('refundKey.intro', { name: form.firstName, amount: money(form.amountCents, locale), event: form.eventName })}</p>
              {form.received && !correcting && (
                <div className="account__notice account__notice--ok" role="status" data-testid="refund-key-received">
                  <h2>{t(sent ? 'refundKey.sentTitle' : 'refundKey.receivedTitle')}</h2>
                  <p>{t('refundKey.receivedBody')}</p>
                  <p>
                    <button className="account__button account__button--quiet" type="button" onClick={() => setCorrecting(true)}>
                      {t('refundKey.correct')}
                    </button>
                  </p>
                </div>
              )}
              {showForm && (
                <form className="reg-form account__card" onSubmit={(e) => void submit(e)} noValidate data-testid="refund-key-form">
                  <div className="reg-form__field">
                    <label htmlFor="refund-key-type">{t('refundKey.type')}</label>
                    <select id="refund-key-type" value={type} onChange={(e) => setType(e.target.value as PixKeyType)}>
                      {PIX_KEY_TYPES.map((option) => (
                        <option key={option} value={option}>
                          {t(`refundKey.types.${option}`)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="reg-form__field">
                    <label htmlFor="refund-key-value">{t('refundKey.key')}</label>
                    <input
                      id="refund-key-value"
                      type={type === 'EMAIL' ? 'email' : 'text'}
                      inputMode={type === 'CPF' ? 'numeric' : type === 'PHONE' ? 'tel' : undefined}
                      value={key}
                      onChange={(e) => setKey(e.target.value)}
                      maxLength={100}
                      autoComplete="off"
                      aria-describedby="refund-key-hint"
                      aria-invalid={error === 'invalid_pix_key' || undefined}
                    />
                    <p className="reg-form__hint" id="refund-key-hint">
                      {t(`refundKey.hints.${type}`)}
                    </p>
                  </div>
                  <p className="reg-form__hint">{t('refundKey.ownAccount')}</p>
                  {error && (
                    <p className="reg-form__error reg-form__error--global" role="alert">
                      {t(`refundKey.errors.${error}`)}
                    </p>
                  )}
                  <div className="account__actions">
                    <button className="account__button" type="submit" disabled={busy}>
                      {t('refundKey.send')}
                    </button>
                    {correcting && (
                      <button className="account__button account__button--quiet" type="button" disabled={busy} onClick={() => setCorrecting(false)}>
                        {t('common.cancel')}
                      </button>
                    )}
                    <Processing when={busy} />
                  </div>
                  <p className="reg-form__hint">{t('refundKey.privacy')}</p>
                </form>
              )}
            </>
          )}
        </div>
      </section>
    </>
  );
}
