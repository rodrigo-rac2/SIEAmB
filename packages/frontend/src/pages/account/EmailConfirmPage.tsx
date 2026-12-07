import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { PageHeader } from '../../components/shared/PageHeader';
import { useAuth } from '../../contexts/AuthContext';
import { AccountError, confirmAccountEmail, type AccountErrorCode } from '../../services/account';
import { NotFoundPage } from '../NotFoundPage';
import './Account.css';
import { useAccountPaths } from './useAccountPaths';

type Outcome = 'done' | 'already' | AccountErrorCode;

// The link is spent on its first use; keep the outcome so a second mount shows the same.
const outcomes = new Map<string, Promise<Outcome>>();

const confirmOnce = (token: string, eventSlug: string, locale: string): Promise<Outcome> => {
  let outcome = outcomes.get(token);
  if (!outcome) {
    outcome = confirmAccountEmail(token, eventSlug, locale)
      .then((answer): Outcome => (answer.already ? 'already' : 'done'))
      .catch((err: unknown): Outcome => (err instanceof AccountError ? err.code : 'generic'));
    outcomes.set(token, outcome);
  }
  return outcome;
};

/** What the page says for each refusal that is its own; the others use the texts of the account screens. */
const OWN_ERRORS: Partial<Record<AccountErrorCode, string>> = {
  link_expired: 'account.emailConfirm.expired',
  email_in_use: 'account.emailConfirm.inUse',
};

/** `/:event/conta/confirmar-email?t=<token>`: the click that confirms a second address of an account (#422). */
export function EmailConfirmPage() {
  const { t, i18n } = useTranslation();
  const auth = useAuth();
  const paths = useAccountPaths();
  const [params] = useSearchParams();
  const token = params.get('t');
  const [state, setState] = useState<'checking' | Outcome>(token ? 'checking' : 'link_not_found');

  const { enabled } = auth;
  const { ready, slug: eventSlug } = paths;
  const locale = i18n.language;
  useEffect(() => {
    // Where accounts are off the page does not exist, and must not spend the link.
    if (!token || !enabled || !ready) return;
    let active = true;
    void confirmOnce(token, eventSlug, locale).then((outcome) => {
      if (active) setState(outcome);
    });
    return () => {
      active = false;
    };
  }, [enabled, ready, token, eventSlug, locale]);

  if (!auth.enabled) return <NotFoundPage />;
  if (!paths.ready) return null;

  const ok = state === 'done' || state === 'already';
  return (
    <>
      <PageHeader title={t('account.emailConfirm.title')} />
      <section className="section">
        <div className="container account">
          {state === 'checking' && <p role="status">{t('account.password.checking')}</p>}
          {ok && (
            <div className="account__notice account__notice--ok" role="status" data-testid="email-confirmed">
              <h2>{t(state === 'done' ? 'account.emailConfirm.doneTitle' : 'account.emailConfirm.alreadyTitle')}</h2>
              <p>{t('account.emailConfirm.doneBody')}</p>
            </div>
          )}
          {state !== 'checking' && !ok && (
            <div className="account__notice" role="alert" data-testid="email-confirm-error">
              <p>{t(OWN_ERRORS[state] ?? `account.errors.${state}`)}</p>
            </div>
          )}
          <p className="account__links">
            <Link to={auth.accessToken ? paths.data : paths.login}>{t(auth.accessToken ? 'account.data.title' : 'account.login.title')}</Link>
          </p>
        </div>
      </section>
    </>
  );
}
