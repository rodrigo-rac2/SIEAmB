import { formatCpf, isPassportCountry, isValidCpf, isValidPassport, maskCpf } from '@sieamb/shared';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { Account, ProfileInput } from '../../services/account';
import { Processing } from '../shared/Processing';
import { DocumentFields, type DocumentValue } from './DocumentFields';

/** What the person may change about their own account: name, institution, and a document not given yet. */
export function ProfileForm({
  account,
  onSave,
}: {
  account: Account;
  onSave: (input: ProfileInput) => Promise<string | null>;
}) {
  const { t } = useTranslation();
  const { user } = account;
  const [fullName, setFullName] = useState(user.fullName);
  // A name saved from elsewhere on the page (the registration's, #369) shows here at once.
  useEffect(() => setFullName(user.fullName), [user.fullName]);
  const [institution, setInstitution] = useState(user.institution ?? '');
  // Each kind of document is given once (ADR-010): what the account has is shown and cannot
  // be changed; what it lacks can be typed. An account from before starts with what was
  // typed when it was asked for, if anything.
  const locked = { cpf: Boolean(user.cpf), passport: Boolean(user.passport) };
  const shown = useCallback(
    (): DocumentValue => ({
      cpf: user.cpf ? formatCpf(user.cpf) : maskCpf(user.pendingDocument?.cpf ?? ''),
      passport: user.passport ?? user.pendingDocument?.passport ?? '',
      country: user.passport ? user.country : (user.pendingDocument?.country ?? ''),
    }),
    [user.cpf, user.passport, user.country, user.pendingDocument],
  );
  const [document, setDocument] = useState<DocumentValue>(shown);
  // What was just saved comes back as the account's, locked.
  useEffect(() => setDocument(shown()), [shown]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSaved(false);
    const input: ProfileInput = { fullName: fullName.trim(), institution: institution.trim() };
    // Only what the account does not have yet is sent, and checked first by the server's own rules.
    const passport = document.passport.trim();
    if (!locked.cpf && document.cpf.trim()) {
      if (!isValidCpf(document.cpf)) return setError(t('account.errors.invalid_cpf'));
      input.cpf = document.cpf;
    }
    if (!locked.passport && passport) {
      if (!isValidPassport(passport)) return setError(t('account.errors.invalid_passport'));
      if (!isPassportCountry(document.country)) return setError(t('account.errors.invalid_country'));
      input.passport = passport;
      input.country = document.country;
    }
    setBusy(true);
    const problem = await onSave(input);
    setBusy(false);
    if (problem) setError(problem);
    else setSaved(true);
  };

  return (
    <form className="reg-form" onSubmit={(e) => void submit(e)} noValidate>
      <div className="reg-form__field">
        <label htmlFor="profile-email">{t('account.email')}</label>
        <input id="profile-email" type="email" value={user.email} readOnly disabled />
      </div>
      <div className="reg-form__field">
        <label htmlFor="profile-name">{t('registration.fullName')}</label>
        <input
          id="profile-name"
          type="text"
          autoComplete="name"
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
        />
      </div>
      <div className="reg-form__field">
        <label htmlFor="profile-institution">{t('registration.institution')}</label>
        <input
          id="profile-institution"
          type="text"
          autoComplete="organization"
          value={institution}
          onChange={(e) => setInstitution(e.target.value)}
        />
      </div>
      <DocumentFields idPrefix="profile" value={document} onChange={setDocument} locked={locked} disabled={busy} />
      <p className="reg-form__hint">
        {locked.cpf && locked.passport ? t('account.area.documentLockedHint') : t('account.area.documentHint')}
      </p>
      {error && (
        <p className="reg-form__error reg-form__error--global" role="alert">
          {error}
        </p>
      )}
      {saved && (
        <p className="account__notice account__notice--ok" role="status">
          {t('account.area.saved')}
        </p>
      )}
      <span className="account__actions">
        <button className="reg-form__submit" type="submit" disabled={busy}>
          {t('common.save')}
        </button>
        <Processing when={busy} />
      </span>
    </form>
  );
}
