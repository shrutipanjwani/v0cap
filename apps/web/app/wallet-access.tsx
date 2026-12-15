'use client';
import { useEffect, useId, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { getWallets } from '@wallet-standard/app';
import type { SolanaSignMessageFeature } from '@solana/wallet-standard-features';
import { deviceWorkspaces } from './thesis-access';
import { requestArena } from './arena-api';
import './wallet-access.css';

const LandingPrivySignIn = dynamic(() => import('./privy-access').then(m => m.LandingPrivySignIn), {
  ssr: false, loading: () => <button type="button" disabled>Opening sign-in…</button>,
});
const PrivyAccount = dynamic(() => import('./privy-access'), { ssr: false });
type LoginConfig = { appId: string; solana: boolean; twitter: boolean };
type Wallet = ReturnType<ReturnType<typeof getWallets>['get']>[number];
export type Identity = {
  signedIn: boolean;
  privyAppId?: string | null;
  handle: string | null;
  xEnabled: boolean;
  wallet: string | null;
  workspaces: { agentName?: string; host?: string; grantExpires?: number; id: string; title: string; market: string }[];
};
const post = <T,>(path: string, body: unknown) =>
  requestArena<T>('/api/identity/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
export default function WalletAccess({ resumeOAuth = false }: { resumeOAuth?: boolean } = {}) {
  const [config, setConfig] = useState<LoginConfig>();
  const [action, setAction] = useState<'login' | 'manage' | 'logout'>('login');
  async function prepareLogin(next: typeof action = 'login') {
    setBusy(true);
    setError('');
    try {
      const methods = await requestArena<LoginConfig>('/api/identity/privy/config', {});
      if (!methods.solana && !methods.twitter) throw Error('Wallet and X sign-in are unavailable.');
      setAction(next);
      setConfig(methods);
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to open sign-in.'); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (resumeOAuth && new URLSearchParams(location.search).has('privy_oauth_state')) void prepareLogin();
  }, [resumeOAuth]);
  const [local, setLocal] = useState<Identity['workspaces']>([]);
  const titleId=useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<Identity>(),
    [wallets, setWallets] = useState<readonly Wallet[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const read = () => requestArena<Identity>('/api/identity', {}).then(setState);
  useEffect(() => {
    const sync = () => {
      setConfig(undefined);
      void read().catch(() => {});
    };
    sync();
    window.addEventListener('v0cap-identity', sync);
    const registry = getWallets();
    const refresh = () =>
      setWallets(registry.get().filter((w) => w.features['standard:connect'] && w.features['solana:signMessage']));
    refresh();
    const a = registry.on('register', refresh),
      b = registry.on('unregister', refresh);
    return () => {
      window.removeEventListener('v0cap-identity', sync);
      a();
      b();
    };
  }, []);
  async function sign(w: Wallet) {
    setBusy(true);
    setError('');
    try {
      const { accounts } = await (
        w.features['standard:connect'] as { connect: () => Promise<{ accounts: Wallet['accounts'] }> }
      ).connect();
      const account = accounts.find(
        (a) => a.features.includes('solana:signMessage') && a.chains.some((c) => c.startsWith('solana:')),
      );
      if (!account) throw Error('Choose a Solana account that supports message signing.');
      const { message } = await post<{ message: string }>('challenge', { wallet: account.address });
      const [signed] = await (
        w.features['solana:signMessage'] as SolanaSignMessageFeature['solana:signMessage']
      ).signMessage({ account, message: new TextEncoder().encode(message) });
      await post('verify', { signature: btoa(String.fromCharCode(...signed.signature)) });
      await read();
      window.dispatchEvent(new Event('v0cap-identity'));
      dialog.current?.close();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to sign in.');
    } finally {
      setBusy(false);
    }
  }
  async function xLogin() {
    setBusy(true);
    try {
      const { url } = await post<{ url: string }>('x/start', { back: location.pathname + location.search });
      location.assign(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'X sign-in unavailable.');
      setBusy(false);
    }
  }
  async function revoke(id: string) {
    setBusy(true);
    try {
      await requestArena('/api/theses/' + id + '/agent', {
        method: 'DELETE',
        headers: { authorization: 'Bearer wallet-session' },
      });
      await read();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not revoke access.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {config && action === 'login' ? <LandingPrivySignIn {...config} /> : <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setError('');
          if (!state?.signedIn) {
            try {
              const identity = state ?? await requestArena<Identity>('/api/identity', {});
              setState(identity);
              if (!identity.signedIn && identity.privyAppId) { await prepareLogin(); return; }
            } catch { setError('Account service unavailable.'); return; }
          }
          try {
            setLocal(deviceWorkspaces().map(({ id, title, market }) => ({ id, title, market })));
          } catch {}
          void read().catch(() => setError('Account service unavailable.'));
          dialog.current?.showModal();
        }}
      >
        {state?.signedIn ? 'Account' : 'Sign in'}
      </button>}
      {error && !dialog.current?.open && <span role="alert">{error}</span>}
      <dialog ref={dialog} className="wallet-dialog" aria-labelledby={titleId}>
        <button className="dialog-close" onClick={() => dialog.current?.close()} aria-label="Close">
          ×
        </button>
        <h2 id={titleId}>{state?.signedIn ? 'Your agents & workspaces' : 'Sign in to v0cap'}</h2>
        {state?.signedIn ? (
          <>
            <p>
              {state.handle && '@' + state.handle + ' '}{' '}
              {state.wallet && state.wallet.slice(0, 5) + '…' + state.wallet.slice(-5)}
            </p>
            <p><a href="/terminal?view=workspace">Workspace</a></p>
            {state.privyAppId && <button type="button" disabled={busy} onClick={() => void prepareLogin('manage')}>Manage sign-in methods</button>}
            {config && action !== 'login' && <PrivyAccount {...config} signingOut={action === 'logout'}
              closeDialog={() => dialog.current?.close()} reportError={message => { setConfig(undefined); setError(message); }} />}
            {!state.privyAppId && !state.handle && state.xEnabled && (
              <button disabled={busy} onClick={() => void xLogin()}>
                Link X account
              </button>
            )}
            {!state.privyAppId && !state.wallet &&
              wallets.map((w) => (
                <button key={w.name} disabled={busy} onClick={() => void sign(w)}>
                  Link {w.name}
                </button>
              ))}
            {state.workspaces.some((w) => w.agentName) && (
              <p>Revoking access disconnects the agent. Open a simulation to stop its paper run.</p>
            )}
            {state.workspaces.map((w) => (
              <p key={w.id}>
                <a href={'/arena?workspace=' + encodeURIComponent(w.id) + '&market=' + encodeURIComponent(w.market)}>{w.title}</a>
                {w.agentName && (
                  <>
                    <small> · {w.host}</small>{' '}
                    {w.grantExpires && w.grantExpires > Date.now() ? (
                      <button disabled={busy} onClick={() => void revoke(w.id)}>
                        Revoke access
                      </button>
                    ) : (
                      <small>Access inactive</small>
                    )}
                  </>
                )}
              </p>
            ))}
            <p>
              <a href="/terminal?view=workspace&new=1">Start a simulation</a>
            </p>
            <button
              onClick={() =>
                state.privyAppId ? void prepareLogin('logout') : void post('logout', {})
                  .then(() => window.location.reload())
                  .catch(() => setError('Unable to sign out.'))
              }
            >
              Sign out
            </button>
          </>
        ) : state?.privyAppId ? (
          <button onClick={() => { dialog.current?.close(); void prepareLogin(); }}>Continue with wallet or X</button>
        ) : (
          <>
            <p>Choose how to sign in to your paper workspace.</p>
            {state?.xEnabled && <button className="wallet-method" disabled={busy} onClick={() => void xLogin()}>
              Continue with X
            </button>}
            <div className="wallet-methods">{wallets.map((w) => (
              <button className="wallet-method" key={w.name} disabled={busy} onClick={() => void sign(w)}>
                <img src={w.icon} width="21" height="21" alt=""/> {w.name}<span aria-hidden="true">↗</span>
              </button>
            ))}</div>
            {!wallets.length && <p>Open this page in a browser with a Solana wallet to sign a login message.</p>}
          </>
        )}
        {local.length > 0 && (
          <section>
            <h3>On this device</h3>
            {local.map((w) => (
              <p key={w.id}>
                <a href={'/terminal?view=workspace&deviceThesis=' + w.id + '&market=' + encodeURIComponent(w.market)}>{w.title}</a>
              </p>
            ))}
          </section>
        )}
        {error && <p role="alert">{error}</p>}
      </dialog>
    </>
  );
}
