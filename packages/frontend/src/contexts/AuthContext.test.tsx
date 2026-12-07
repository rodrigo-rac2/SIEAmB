import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth, type SignInError } from './AuthContext';

const client = {
  auth: {
    getSession: vi.fn(async () => ({ data: { session: null } })),
    onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    signInWithPassword: vi.fn(),
    setSession: vi.fn(async () => ({ error: null })),
    signOut: vi.fn(),
  },
};
vi.mock('../services/account', () => ({ accountsEnabled: () => true, getAuthClient: () => client }));

let signIn: (email: string, password: string) => Promise<SignInError | null>;
function Probe() {
  signIn = useAuth().signIn;
  return <span>ready</span>;
}
const mount = async () => {
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
  await screen.findByText('ready');
  await waitFor(() => expect(client.auth.getSession).toHaveBeenCalled());
};
const refused = { error: { code: 'invalid_credentials', status: 400 } };
const server = (status: number, body: unknown = {}) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  client.auth.signInWithPassword.mockReset();
  client.auth.setSession.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe('signing in (#416)', () => {
  it('with the login address: the login service alone, and the server is not asked', async () => {
    client.auth.signInWithPassword.mockResolvedValue({ error: null });
    const fetchMock = server(200);
    vi.stubGlobal('fetch', fetchMock);
    await mount();
    expect(await signIn(' Maria@UFCG.edu.br ', 'uma-senha-longa')).toBeNull();
    expect(client.auth.signInWithPassword).toHaveBeenCalledWith({ email: 'maria@ufcg.edu.br', password: 'uma-senha-longa' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('with another e-mail of the account: the server answers with the session, which is kept', async () => {
    client.auth.signInWithPassword.mockResolvedValue(refused);
    const fetchMock = server(200, { accessToken: 'a-1', refreshToken: 'r-1' });
    vi.stubGlobal('fetch', fetchMock);
    await mount();
    expect(await signIn('maria@gmail.com', 'uma-senha-longa')).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/account/login', expect.objectContaining({ method: 'POST', body: JSON.stringify({ email: 'maria@gmail.com', password: 'uma-senha-longa' }) }));
    expect(client.auth.setSession).toHaveBeenCalledWith({ access_token: 'a-1', refresh_token: 'r-1' });
  });

  it.each([
    ['the server refuses too', server(401, { error: 'invalid_credentials' }), 'invalid_credentials'],
    ['the server cannot be reached', vi.fn(async () => Promise.reject(new Error('offline'))), 'invalid_credentials'],
    ['the answer has no session in it', server(200, {}), 'invalid_credentials'],
    ['there were too many tries', server(429, { error: 'too_many_attempts' }), 'too_many_attempts'],
  ])('says the usual thing when %s, and keeps no session', async (_name, fetchMock, expected) => {
    client.auth.signInWithPassword.mockResolvedValue(refused);
    vi.stubGlobal('fetch', fetchMock);
    await mount();
    expect(await signIn('maria@gmail.com', 'errada-errada')).toBe(expected);
    expect(client.auth.setSession).not.toHaveBeenCalled();
  });

  it('an unconfirmed e-mail is still told so, without asking the server', async () => {
    client.auth.signInWithPassword.mockResolvedValue({ error: { code: 'email_not_confirmed', status: 400 } });
    const fetchMock = server(200);
    vi.stubGlobal('fetch', fetchMock);
    await mount();
    expect(await signIn('maria@ufcg.edu.br', 'uma-senha-longa')).toBe('email_not_confirmed');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
