'use client';
import { useEffect, useRef, useState } from 'react';
import { getWallets } from '@wallet-standard/app';
import type { SolanaSignMessageFeature } from '@solana/wallet-standard-features';
import { deviceWorkspaces } from './thesis-access';
import { requestArena } from './arena-api';

type Wallet = ReturnType<ReturnType<typeof getWallets>['get']>[number];
type Identity = { wallet: string | null; workspaces: { id: string; title: string; market: string }[] };
const post = <T,>(path: string, body: unknown) =>
  requestArena<T>('/api/identity/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
export default function WalletAccess() {
  const [local, setLocal] = useState<Identity['workspaces']>([]);
  const dialog = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<Identity>(),
    [wallets, setWallets] = useState<readonly Wallet[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const read = () => requestArena<Identity>('/api/identity', {}).then(setState);
  useEffect(() => {
    void read().catch(() => {});
    const registry = getWallets();
    const refresh = () =>
      setWallets(registry.get().filter((w) => w.features['standard:connect'] && w.features['solana:signMessage']));
    refresh();
    const a = registry.on('register', refresh),
      b = registry.on('unregister', refresh);
    return () => {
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
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to sign in.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setError('');
          try {
            setLocal(deviceWorkspaces().map(({ id, title, market }) => ({ id, title, market })));
          } catch {}
          void read().catch(() => setError('Account service unavailable.'));
          dialog.current?.showModal();
        }}
      >
        {state?.wallet ? 'Account' : 'Sign in'}
      </button>
      <dialog ref={dialog} className="product-dialog">
        <button className="dialog-close" onClick={() => dialog.current?.close()} aria-label="Close">
          ×
        </button>
        <h2>{state?.wallet ? 'Your workspaces' : 'Sign in with your wallet'}</h2>
        {state?.wallet ? (
          <>
            <p>
              {state.wallet.slice(0, 5)}…{state.wallet.slice(-5)}
            </p>
            {state.workspaces.map((w) => (
              <p key={w.id}>
                <a href={'/workspace?accountThesis=' + w.id + '&market=' + encodeURIComponent(w.market)}>{w.title} ↗</a>
              </p>
            ))}
            <p>
              <a href="/workspace?new=1">Start a simulation ↗</a>
            </p>
            <button
              onClick={() =>
                void post('logout', {})
                  .then(() => window.location.reload())
                  .catch(() => setError('Unable to sign out.'))
              }
            >
              Sign out
            </button>
          </>
        ) : (
          <>
            <p>Sign one message to reopen your simulations on another device.</p>
            {wallets.map((w) => (
              <button key={w.name} disabled={busy} onClick={() => void sign(w)}>
                {w.name}
              </button>
            ))}
            {!wallets.length && (
              <p>
                Open this page in a browser with a Solana wallet, or <a href="/workspace">continue on this device</a>.
              </p>
            )}
          </>
        )}
        {local.length > 0 && (
          <section>
            <h3>On this device</h3>
            {local.map((w) => (
              <p key={w.id}>
                <a href={'/workspace?deviceThesis=' + w.id + '&market=' + encodeURIComponent(w.market)}>{w.title} ↗</a>
              </p>
            ))}
          </section>
        )}
        {error && <p role="alert">{error}</p>}
      </dialog>
    </>
  );
}
