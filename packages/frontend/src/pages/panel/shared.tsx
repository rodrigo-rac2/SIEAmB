import { useCallback, useEffect, useState } from 'react';

// What every tab of the organisation area shares.

export const day = (iso: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeZone: 'America/Fortaleza' }).format(new Date(iso));
export const money = (cents: number, locale: string) =>
  new Intl.NumberFormat(locale, { style: 'currency', currency: 'BRL' }).format(cents / 100);

export interface TabProps {
  token: string;
  slug: string;
  /** Turns a failure into the text to show. */
  message: (err: unknown) => string;
}

export function useLoad<T>(load: () => Promise<T>, message: (err: unknown) => string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      setData(await load());
      setError(null);
    } catch (err) {
      setError(message(err));
    }
  }, [load, message]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, setError, reload };
}

export function Problem({ text }: { text: string | null }) {
  return text ? (
    <p className="reg-form__error reg-form__error--global" role="alert">
      {text}
    </p>
  ) : null;
}
