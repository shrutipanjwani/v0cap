import Link from 'next/link';
import WalletAccess from './wallet-access';

export default function ProductNav() {
  return (
    <header className="product-nav">
      <Link href="/" className="brand" aria-label="v0cap home">
        v0cap
      </Link>
      <nav aria-label="Workspace">
        <Link href="/arena">Arena</Link>
        <Link href="/terminal">Terminal</Link>
        <WalletAccess />
      </nav>
    </header>
  );
}
