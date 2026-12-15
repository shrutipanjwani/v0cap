'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PrivyProvider, useLinkAccount, usePrivy } from '@privy-io/react-auth';
import { toSolanaWalletConnectors } from '@privy-io/react-auth/solana';
import { requestArena } from './arena-api';

const connectors = toSolanaWalletConnectors();
type Methods = { solana: boolean; twitter: boolean };
type AccountProps = Methods & {
  signingOut: boolean;
  closeDialog: () => void;
  reportError: (message: string) => void;
};

function AccountControls({ solana, twitter, signingOut, closeDialog, reportError }: AccountProps) {
  const { ready, authenticated, user, logout, getAccessToken } = usePrivy();
  const started = useRef(false);
  const { linkTwitter, linkWallet } = useLinkAccount({
    onSuccess: async () => {
      try {
        await establishSession(getAccessToken);
        window.dispatchEvent(new Event('v0cap-identity'));
      } catch { reportError('Could not sync your sign-in methods.'); }
    },
    onError: () => reportError('Account linking did not complete.'),
  });
  useEffect(() => {
    if (!ready || !signingOut || started.current) return;
    started.current = true;
    async function signOut() {
      if (authenticated) await logout();
      await requestArena('/api/identity/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      location.reload();
    }
    void signOut().catch(() => reportError('Could not finish signing out. Try again.'));
  }, [ready, authenticated, signingOut, logout, reportError]);

  if (signingOut || !ready) return <p role="status">{signingOut ? 'Signing out…' : 'Loading sign-in methods…'}</p>;
  const hasWallet = user?.linkedAccounts.some(a => a.type === 'wallet' && a.chainType === 'solana');
  return <>
    {twitter && (user?.twitter ? <p>X linked to @{user.twitter.username}</p> :
      <button onClick={() => { closeDialog(); linkTwitter(); }}>Link X</button>)}
    {solana && (hasWallet ? <p>Solana wallet linked</p> :
      <button onClick={() => { closeDialog(); linkWallet(); }}>Link Solana wallet</button>)}
  </>;
}
function Provider({ appId, children }: { appId: string; children: ReactNode }) {
  return (
    <PrivyProvider
      appId={appId}
      config={{
        loginMethods: ['wallet', 'twitter'],
        appearance: { theme: document.documentElement.dataset.theme === 'light' ? 'light' : 'dark', accentColor: document.documentElement.dataset.theme === 'light' ? '#302e30' : '#B9B9BF', walletChainType: 'solana-only' },
        externalWallets: { solana: { connectors } },
        embeddedWallets: { solana: { createOnLogin: 'off' }, ethereum: { createOnLogin: 'off' } },
      }}
    >
      {children}
    </PrivyProvider>
  );
}

async function establishSession(getAccessToken: () => Promise<string | null>) {
  const token = await getAccessToken();
  if (!token) throw Error('Your session expired. Sign in again.');
  await requestArena('/api/identity/privy', { method: 'POST', headers: { authorization: 'Bearer ' + token } });
}

function LandingLogin({ solana, twitter, onSignedIn, onCancel }: Methods & { onCancel?: () => void; onSignedIn: () => void }) {
  const { ready, authenticated, isModalOpen, login, getAccessToken } = usePrivy();
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !isModalOpen && !authenticated) onCancel?.();
    wasOpen.current = isModalOpen;
  }, [authenticated, isModalOpen, onCancel]);
  const opened = useRef(false);
  const exchanging = useRef(false);
  const [error, setError] = useState('');
  function open() {
    const loginMethods: ('wallet' | 'twitter')[] = [];
    if (solana) loginMethods.push('wallet');
    if (twitter) loginMethods.push('twitter');
    login({ loginMethods });
  }
  async function finish() {
    if (exchanging.current) return;
    exchanging.current = true;
    setError('');
    try {
      await establishSession(getAccessToken);
      onSignedIn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to verify your identity.');
      exchanging.current = false;
    }
  }
  useEffect(() => {
    if (!ready) return;
    if (authenticated) { void finish(); return; }
    if (!opened.current) { opened.current = true; open(); }
  }, [ready, authenticated]);
  return <>
    <button type="button" disabled={!ready || (authenticated && !error)} onClick={() => authenticated ? void finish() : open()}>
      {ready ? 'Sign in' : 'Opening sign-in…'}
    </button>
    {error && <span role="alert">{error}</span>}
  </>;
}

export function LandingPrivySignIn({ appId, ...methods }: Methods & { appId: string; onCancel?: () => void; onSignedIn: () => void }) {
  return <Provider appId={appId}><LandingLogin {...methods} /></Provider>;
}

export default function PrivyAccount({ appId, ...props }: AccountProps & { appId: string }) {
  return <Provider appId={appId}><AccountControls {...props} /></Provider>;
}
