'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import AgentEntry from './agent-entry';
import WalletAccess from './wallet-access';

export default function ProductNav({ landing = false }: { landing?: boolean }) {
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
      <nav aria-label="Workspace">
        <div className="product-nav-links">
          <Link href="/terminal">Terminal</Link>
          <Link href={landing ? '#how' : '/#how'}>How it works</Link>
          <Link href="/arena">Arena</Link>
          <Link href="/docs">Docs</Link>
        </div>
        <div className="product-nav-actions">
          <WalletAccess inline={landing} />
          <AgentEntry label="Get started" />
        </div>
      </nav>
    </header>
  );
}
