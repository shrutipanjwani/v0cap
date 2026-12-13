import WalletAccess from '../wallet-access';
import '../product.css';
import Link from 'next/link';
import ArenaFunctions from '../arena-functions';

export default function WorkspaceHeader({ fills = false }: { fills?: boolean }) {
  return <header className="header"><div className="shell header-content">
    <Link href="/" className="brand">v0cap</Link>
    <nav aria-label="Workspace"><ArenaFunctions /><Link href="/terminal">Terminal</Link><Link href="/arena">Arena</Link>
      {fills ? <Link href="/workspace?market=BTC-PERP">Private workspace</Link> : <Link href="/workspace/fills">BTC execution replay</Link>}
    <WalletAccess /></nav>
  </div></header>;
}
