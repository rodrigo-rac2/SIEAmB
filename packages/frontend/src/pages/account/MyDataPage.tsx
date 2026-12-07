import { formatCpf } from '@sieamb/shared';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { ProfileForm } from '../../components/account/ProfileForm';
import { Loading, PageLoading } from '../../components/shared/Loading';
import { PageHeader } from '../../components/shared/PageHeader';
import { Processing } from '../../components/shared/Processing';
import { useAuth } from '../../contexts/AuthContext';
import { useEvent } from '../../contexts/EventContext';
import {
  accountErrorText,
  addOwnEmail,
  removeOwnEmail,
  requestEmailConfirm,
  fetchAccount,
  saveProfile,
  type Account,
  type AccountRegistration,
  type ProfileInput,
  type RegistrationDifference,
} from '../../services/account';
import { NotFoundPage } from '../NotFoundPage';
import '../../components/registration/RegistrationForm.css';
import './Account.css';
import { useAccountPaths } from './useAccountPaths';

/** A CPF as people write it; a passport with the country it is from. */
const documentText = (form: { cpf: string | null; passport: string | null; country: string }): string =>
  [form.cpf ? formatCpf(form.cpf) : null, form.passport ? `${form.passport} (${form.country})` : null]
    .filter(Boolean)
    .join(' · ');

/** What was typed in the registration form, with each line that is not what the account says marked. */
function RegistrationData({
  registration,
  contact,
  onUseName,
}: {
  registration: AccountRegistration;
  contact: string;
  /** Takes the registration's name into the account; answers with what went wrong, if anything. */
  onUseName: (name: string) => Promise<string | null>;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [used, setUsed] = useState(false);
  const { form } = registration;
  const differences = registration.differences ?? [];
  const differs = (what: RegistrationDifference) => differences.includes(what);

  const takeName = async () => {
    if (!form) return;
    setBusy(true);
    setError(null);
    const problem = await onUseName(form.fullName);
    setBusy(false);
    if (problem) setError(problem);
    else setUsed(true);
  };

  const line = (label: string, value: string | null, what?: RegistrationDifference) =>
    value ? (
      <>
        <dt>{label}</dt>
        <dd className={what && differs(what) ? 'account__data-differs' : undefined} data-differs={what && differs(what) ? what : undefined}>
          {value}
          {what && differs(what) && <span className="account__data-flag"> {t('account.data.differs')}</span>}
        </dd>
      </>
    ) : null;

  return (
    <div className="account__card" data-testid="registration-data">
      <h3>{registration.eventName}</h3>
      <dl className="account__data">
        {form && line(t('registration.fullName'), form.fullName, 'name')}
        {form && line(t('registration.email'), form.email, 'email')}
        {form && line(t('account.document.title'), documentText(form), 'document')}
        {form && line(t('registration.institution'), form.institution)}
        {line(
          t('registration.category'),
          t(`registration.categories.${registration.category}`, { defaultValue: registration.category }),
        )}
        {line(
          t('registration.modality'),
          t(`registration.modalities.${registration.modality}`, { defaultValue: registration.modality }),
        )}
        {line(t('account.data.state'), t(`account.area.states.${registration.state}`))}
      </dl>
      {form && differences.length === 0 && !used && <p className="reg-form__hint">{t('account.data.same')}</p>}
      {differs('name') && form && (
        <div className="account__notice" role="status" data-testid="difference-name">
          <p>{t('account.data.differences.name')}</p>
          <div className="account__actions">
            <button className="account__button" type="button" disabled={busy} onClick={() => void takeName()}>
              {t('account.data.useName')}
            </button>
            <Processing when={busy} />
          </div>
        </div>
      )}
      {used && (
        <p className="account__notice account__notice--ok" role="status">
          {t('account.data.nameUsed')}
        </p>
      )}
      {error && (
        <p className="reg-form__error reg-form__error--global" role="alert">
          {error}
        </p>
      )}
      {(['email', 'document'] as const)
        .filter((what) => differs(what))
        .map((what) => (
          <p className="account__notice" role="status" key={what} data-testid={`difference-${what}`}>
            {t(`account.data.differences.${what}`)} {t('account.data.askOrganisers')}{' '}
            <Link to={contact}>{t('account.data.contact')}</Link>
          </p>
        ))}
    </div>
  );
}

/** An address kept on the account that was never confirmed, with the button that sends its link again (#422). */
function UnconfirmedEmail({ email, token, eventSlug, onRemoved }: { email: string; token: string; eventSlug: string; onRemoved: () => Promise<void> }) {
  const { t, i18n } = useTranslation();
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState<string | null>(null);
  const resend = async () => {
    setState('sending');
    setError(null);
    try {
      await requestEmailConfirm(token, email, eventSlug, i18n.language);
      setState('sent');
    } catch (err) {
      setError(accountErrorText(t, err));
      setState('idle');
    }
  };
  const remove = async () => {
    setState('sending');
    setError(null);
    try {
      await removeOwnEmail(token, email);
      await onRemoved();
    } catch (err) {
      setError(accountErrorText(t, err));
      setState('idle');
    }
  };
  return (
    <div className="account__data-email" data-testid="unconfirmed-email" aria-busy={state === 'sending'}>
      <span>{email}</span>{' '}
      <button
        className="account__button account__button--quiet"
        type="button"
        disabled={state === 'sending'}
        aria-label={t('account.data.resendFor', { email })}
        onClick={() => void resend()}
      >
        {state === 'sending' ? t('common.processing') : t('account.data.resend')}
      </button>{' '}
      <button
        className="account__button account__button--quiet"
        type="button"
        disabled={state === 'sending'}
        aria-label={t('account.data.removeFor', { email })}
        onClick={() => void remove()}
      >
        {t('account.data.remove')}
      </button>
      {state === 'sent' && (
        <p className="account__notice account__notice--ok" role="status">
          {t('account.data.resent', { email })}
        </p>
      )}
      {error && (
        <p className="reg-form__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** The person adds another e-mail of theirs: it waits in the list until its link is used (#437). */
function EmailAdd({ token, eventSlug, onAdded }: { token: string; eventSlug: string; onAdded: () => Promise<void> }) {
  const { t, i18n } = useTranslation();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    const typed = email.trim();
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const answer = await addOwnEmail(token, typed, eventSlug, i18n.language);
      await onAdded();
      setNotice(t(answer.changed ? 'account.data.added' : 'account.data.alreadyYours', { email: typed }));
      setEmail('');
    } catch (err) {
      setError(accountErrorText(t, err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="account__email-add"
      data-testid="email-add"
      aria-busy={busy}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="reg-form__field">
        <label htmlFor="add-own-email">{t('account.data.addEmail')}</label>
        <input id="add-own-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} autoComplete="email" />
      </div>
      <button className="account__button" type="submit" disabled={busy || !email.trim()}>
        {busy ? t('common.processing') : t('account.data.add')}
      </button>
      <p className="reg-form__hint">{t('account.data.addHint')}</p>
      {notice && (
        <p className="account__notice account__notice--ok" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="reg-form__error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/** `/:event/meus-dados`: what the site holds about the person, next to what their registration says (#369). */
export function MyDataPage() {
  const { t } = useTranslation();
  const auth = useAuth();
  const { event } = useEvent();
  const paths = useAccountPaths();
  const location = useLocation();
  const { accessToken } = auth;
  const [account, setAccount] = useState<Account | null>(null);
  const [error, setError] = useState<string | null>(null);
  const message = useCallback((err: unknown) => accountErrorText(t, err), [t]);

  useEffect(() => {
    if (!accessToken) return;
    let active = true;
    fetchAccount(accessToken)
      .then((data) => active && setAccount(data))
      .catch((err: unknown) => active && setError(message(err)));
    return () => {
      active = false;
    };
  }, [accessToken, message]);

  if (!auth.enabled) return <NotFoundPage />;
  if (auth.loading) return <PageLoading title={t('account.data.title')} />;
  if (!paths.ready) return null;
  if (!accessToken) {
    return <Navigate to={`${paths.login}?next=${encodeURIComponent(location.pathname)}`} replace />;
  }

  const save = async (input: ProfileInput): Promise<string | null> => {
    try {
      setAccount(await saveProfile(accessToken, input));
      return null;
    } catch (err) {
      return message(err);
    }
  };

  /** The list of e-mails changed: read the account again. */
  const reload = async () => setAccount(await fetchAccount(accessToken));

  const here = account?.registrations.filter((r) => r.eventSlug === event?.slug) ?? [];
  const roles = [...new Set((account?.user.roles ?? []).filter((r) => r.eventSlug === event?.slug).map((r) => r.role))];
  const otherEmails = account?.user.otherEmails ?? [];
  const unconfirmedEmails = account?.user.unconfirmedEmails ?? [];
  const waiting = account?.suggestions.some((s) => s.eventSlug === event?.slug) ?? false;

  return (
    <>
      <PageHeader title={t('account.data.title')} />
      <section className="section">
        <div className="container account">
          {error && (
            <p className="reg-form__error reg-form__error--global" role="alert">
              {error}
            </p>
          )}
          {!account && !error && <Loading />}
          {account && (
            <>
              {account.user.documentMissing && (
                <div className="account__notice" role="status" data-testid="document-missing">
                  <h2>{t('account.document.missingTitle')}</h2>
                  <p>{t('account.document.missingBody')}</p>
                </div>
              )}

              <h2>{t('account.data.accountTitle')}</h2>
              <ProfileForm account={account} onSave={save} />
              {(otherEmails.length > 0 || unconfirmedEmails.length > 0 || roles.length > 0) && (
                <dl className="account__data" data-testid="account-extra">
                  {otherEmails.length > 0 && (
                    <>
                      <dt>{t('account.data.otherEmails')}</dt>
                      <dd>{otherEmails.join(', ')}</dd>
                    </>
                  )}
                  {unconfirmedEmails.length > 0 && (
                    <>
                      <dt>{t('account.data.unconfirmedEmails')}</dt>
                      <dd>
                        {unconfirmedEmails.map((email) => (
                          <UnconfirmedEmail key={email} email={email} token={accessToken} eventSlug={paths.slug} onRemoved={reload} />
                        ))}
                      </dd>
                    </>
                  )}
                  {roles.length > 0 && (
                    <>
                      <dt>{t('account.data.roles')}</dt>
                      <dd>{roles.map((role) => t(`panel.roles.${role}`, { defaultValue: role })).join(', ')}</dd>
                    </>
                  )}
                </dl>
              )}

              <EmailAdd token={accessToken} eventSlug={paths.slug} onAdded={reload} />

              <h2 className="account__section">{t('account.data.registrationTitle')}</h2>
              {here.map((r) => (
                <RegistrationData
                  key={r.id}
                  registration={r}
                  contact={paths.contact}
                  onUseName={(fullName) => save({ fullName })}
                />
              ))}
              {here.length === 0 && (
                <div className="account__card" data-testid="no-registration">
                  {/* A registration under another e-mail is joined in Minha área, where the question is asked. */}
                  <p>{waiting ? t('account.data.found') : t('account.area.none')}</p>
                  <div className="account__actions">
                    <Link className="account__button" to={waiting ? paths.area : paths.register}>
                      {waiting ? t('account.area.title') : t('account.area.registerCta')}
                    </Link>
                  </div>
                </div>
              )}

              <p className="account__links account__section">
                <Link to={paths.area}>{t('account.area.title')}</Link>
              </p>
            </>
          )}
        </div>
      </section>
    </>
  );
}
