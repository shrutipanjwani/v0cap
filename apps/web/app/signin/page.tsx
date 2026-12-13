'use client';
import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import WalletAccess from '../wallet-access';
import { requestArena } from '../arena-api';
import '../product.css';
import '../simulation-home.css';

const PrivySignIn = dynamic(() => import('./privy-sign-in'), { ssr: false, loading: () => <p>Loading sign-in…</p> });
export default function SignIn() {
  const [config, setConfig] = useState<{ appId: string; solana: boolean; twitter: boolean } | null>();
  useEffect(() => {
    void requestArena<{ appId: string; solana: boolean; twitter: boolean }>('/api/identity/privy/config', {})
      .then(setConfig)
      .catch(() => setConfig(null));
  }, []);
  useEffect(() => {
    const back = () => {
      const target = new URL(new URLSearchParams(location.search).get('back') || '/', location.origin);
      location.replace(target.origin === location.origin ? target.href : '/');
    };
    window.addEventListener('v0cap-identity', back);
    return () => window.removeEventListener('v0cap-identity', back);
  }, []);
  return (
    <main className="product connect-review">
      <a className="brand" href="/">
        v0cap
      </a>
      <h1>Sign in to your workspace</h1>
      {config && (config.solana || config.twitter || new URLSearchParams(window.location.search).has('logout')) ? (
        <PrivySignIn {...config} />
      ) : (
        <p role="status">
          {config === undefined
            ? 'Loading sign-in…'
            : config
              ? 'Privy sign-in is awaiting activation. You can still use your connected Solana wallet.'
              : 'Sign-in is unavailable. Try again shortly.'}
        </p>
      )}
      {config && !config.solana && !new URLSearchParams(location.search).has('logout') && (
        <WalletAccess nativeFallback />
      )}
    </main>
  );
}
