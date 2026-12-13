'use client';
import { useEffect, useState } from 'react';
import { PrivyProvider, usePrivy } from '@privy-io/react-auth';
import { toSolanaWalletConnectors } from '@privy-io/react-auth/solana';
import { requestArena } from '../arena-api';

const connectors = toSolanaWalletConnectors();
type Methods = { solana: boolean; twitter: boolean };
function SignInForm({ solana, twitter }: Methods) {
  const { ready, authenticated, user, login, logout, getAccessToken, linkTwitter, linkWallet } = usePrivy();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const params = new URLSearchParams(location.search);
  const signingOut = params.get('logout') === '1';
  useEffect(() => {
    if (!signingOut || !ready) return;
    let active = true;
    void (authenticated ? logout() : Promise.resolve())
      .then(() => {
        if (active) location.replace('/');
      })
      .catch(() => setError('Could not sign out of Privy. Try again.'));
    return () => {
      active = false;
    };
  }, [ready, authenticated, signingOut, logout]);
  async function finish() {
    setBusy(true);
    setError('');
    try {
      const token = await getAccessToken();
      if (!token) throw Error('Your session expired. Sign in again.');
      await requestArena('/api/identity/privy', { method: 'POST', headers: { authorization: 'Bearer ' + token } });
      const back = new URL(params.get('back') || '/', location.origin);
      location.replace(back.origin === location.origin ? back.href : '/');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to verify your identity.');
      setBusy(false);
    }
  }
  return (
    <>
      {signingOut || !ready ? (
        <p role="status">{signingOut ? 'Signing out…' : 'Connecting to Privy…'}</p>
      ) : authenticated ? (
        <>
          <p>{user?.twitter?.username ? '@' + user.twitter.username : user?.wallet?.address}</p>
          <button disabled={busy} onClick={() => void finish()}>
            Continue to v0cap
          </button>
          {twitter && !user?.twitter && (
            <button disabled={busy} onClick={() => linkTwitter()}>
              Link X
            </button>
          )}
          {solana && !user?.linkedAccounts.some((a) => a.type === 'wallet' && a.chainType === 'solana') && (
            <button disabled={busy} onClick={() => linkWallet()}>
              Link Solana wallet
            </button>
          )}
          <button disabled={busy} onClick={() => void logout().catch(() => setError('Could not switch accounts.'))}>
            Switch account
          </button>
        </>
      ) : (
        <>
          {solana && <button onClick={() => login({ loginMethods: ['wallet'] })}>Continue with Solana wallet</button>}
          {twitter && <button onClick={() => login({ loginMethods: ['twitter'] })}>Continue with X</button>}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
export default function PrivySignIn({ appId, solana, twitter }: Methods & { appId: string }) {
  return (
    <PrivyProvider
      appId={appId}
      config={{
        loginMethods: ['wallet', 'twitter'],
        appearance: { walletChainType: 'solana-only' },
        externalWallets: { solana: { connectors } },
        embeddedWallets: { solana: { createOnLogin: 'off' }, ethereum: { createOnLogin: 'off' } },
      }}
    >
      <SignInForm solana={solana} twitter={twitter} />
    </PrivyProvider>
  );
}
