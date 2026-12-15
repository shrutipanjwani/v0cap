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
  workspaces: { agentName?: string; host?: string; grantExpires?: number; notionalUsd?: number; id: string; title: string; market: string }[];
};
const post = <T,>(path: string, body: unknown) =>
  requestArena<T>('/api/identity/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
type ReplayPrompt = { title: string; target: string; dismiss: () => void };
const replayKey = 'v0cap:auth:replay';
function replayDestination(value: string | null) {
  if (!value) return;
  const url = new URL(value, location.origin);
  if (url.origin === location.origin && ['/arena','/strategies','/terminal'].includes(url.pathname)
    && (url.searchParams.has('replay') || url.searchParams.has('fork'))) return url.pathname + url.search;
}
export default function WalletAccess({ prompt, resumeOAuth = false, compact = false, arenaAfterSignIn = false }: { prompt?: ReplayPrompt; resumeOAuth?: boolean; compact?: boolean; arenaAfterSignIn?: boolean } = {}) {
  const [config, setConfig] = useState<LoginConfig>();
  const [action, setAction] = useState<'login' | 'manage' | 'logout'>('login');
  const resumeInArena = useRef(false);
  const resumeReplay = useRef<string | undefined>(undefined);
  function isGeneralSignIn() {
    return arenaAfterSignIn && !location.pathname.startsWith('/connect/') && (location.pathname==='/' || !location.search);
  }
  function finishSignIn(openArena: boolean) {
    window.dispatchEvent(new Event('v0cap-identity'));
    const target = prompt?.target ?? resumeReplay.current;
    if (target) {
      if (location.pathname + location.search !== target) location.assign(target);
      return;
    }
    if (openArena && location.pathname + location.search !== '/arena') location.assign('/arena');
  }
  async function prepareLogin(next: typeof action = 'login', resuming = false) {
    setBusy(true);
    setError('');
    try {
      const methods = await requestArena<LoginConfig>('/api/identity/privy/config', {});
      if (!methods.solana && !methods.twitter) throw Error('Wallet and X sign-in are unavailable.');
      if (next === 'login') {
        resumeInArena.current=isGeneralSignIn();
        try {
          const key='v0cap:auth:arena';
          if (resuming) resumeReplay.current = replayDestination(sessionStorage.getItem(replayKey));
          else if (prompt) sessionStorage.setItem(replayKey,prompt.target);
          else sessionStorage.removeItem(replayKey);
          if (resuming) resumeInArena.current=sessionStorage.getItem(key)===location.pathname;
          else if (resumeInArena.current) sessionStorage.setItem(key,location.pathname);
          else sessionStorage.removeItem(key);
        } catch {}
      }
      setAction(next);
      if (next === 'login') dialog.current?.close();
      setConfig(methods);
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to open sign-in.'); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (resumeOAuth && new URLSearchParams(location.search).has('privy_oauth_state')) void prepareLogin('login',true);
  }, [resumeOAuth]);
  const [local, setLocal] = useState<Identity['workspaces']>([]);
  const titleId=useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<Identity>(),
    [wallets, setWallets] = useState<readonly Wallet[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const prompted = !!prompt;
  useEffect(() => {
    if (prompted && !config) dialog.current?.showModal();
  }, [prompted, config]);
  function dismiss() {
    dialog.current?.close();
    prompt?.dismiss();
  }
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
      dialog.current?.close();
      finishSignIn(!state?.signedIn && isGeneralSignIn());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to sign in.');
    } finally {
      setBusy(false);
    }
  }
  async function xLogin() {
    setBusy(true);
    try {
      const { url } = await post<{ url: string }>('x/start', { back: prompt?.target ?? (!state?.signedIn && isGeneralSignIn() ? '/arena' : location.pathname + location.search) });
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
      window.dispatchEvent(new Event('v0cap-identity'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not revoke access.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {config && action === 'login' ? <LandingPrivySignIn {...config} onCancel={prompt ? () => { setConfig(undefined); try {sessionStorage.removeItem(replayKey);} catch {} } : undefined} onSignedIn={()=>{
        try { sessionStorage.removeItem('v0cap:auth:arena'); sessionStorage.removeItem(replayKey); } catch {}
        finishSignIn(resumeInArena.current);
      }}/> : !prompt && <button
        type="button"
        title={compact ? (state?.signedIn ? 'Account settings' : 'Sign in') : undefined}
        aria-label={compact ? (state?.signedIn ? 'Account settings' : 'Sign in') : undefined}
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
        {compact ? <svg width="14" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m5 6 3-3 3 3m-6 4 3 3 3-3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg> : state?.signedIn ? 'Account' : 'Sign in'}
      </button>}
      {error && !dialog.current?.open && <span role="alert">{error}</span>}
      <dialog ref={dialog} className="wallet-dialog" aria-labelledby={titleId} onCancel={() => prompt?.dismiss()} onClick={event => {
        if (event.target === dialog.current) {
          const box=dialog.current.getBoundingClientRect();
          if (event.clientX<box.left || event.clientX>box.right || event.clientY<box.top || event.clientY>box.bottom) dismiss();
        }
      }}>
        <button className="dialog-close" onClick={dismiss} aria-label="Close">
          ×
        </button>
        <h2 id={titleId}>{state?.signedIn ? 'Your agents & workspaces' : prompt?.title ?? 'Sign in to v0cap'}</h2>
        {state?.signedIn ? (
          <>
            <p>
              {state.handle && '@' + state.handle + ' '}{' '}
              {state.wallet && state.wallet.slice(0, 5) + '…' + state.wallet.slice(-5)}
            </p>
            <p><a href="/your-strategies">Your strategies</a></p>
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
          <button onClick={async () => { await prepareLogin(); }}>Continue with wallet or X</button>
        ) : (
          <>
            {(wallets.length > 0 || state?.xEnabled) && <p>Choose how to sign in to your paper workspace.</p>}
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
