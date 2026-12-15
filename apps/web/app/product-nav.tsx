'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import AgentEntry from './agent-entry';
import WalletAccess from './wallet-access';

export default function ProductNav() {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const update = () => setScrolled(window.scrollY > 12);
    update();
    window.addEventListener('scroll', update, { passive: true });
    return () => window.removeEventListener('scroll', update);
  }, []);
  return (
    <header className="product-nav" data-scrolled={scrolled}>
      <Link href="/" className="brand" aria-label="v0cap home">
        v0cap
      </Link>
      <nav aria-label="Main">
        <div className="product-nav-links">
          <Link href="/arena">Arena</Link>
          <Link href="/terminal">Terminal</Link>
          <Link href="/strategies">Strategies</Link>
          <Link href="/docs">Docs</Link>
        </div>
        <div className="product-nav-actions">
          <WalletAccess resumeOAuth arenaAfterSignIn />
          <AgentEntry label="Get started" />
        </div>
      </nav>
    </header>
  );
}
