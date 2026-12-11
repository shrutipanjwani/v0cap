import Link from 'next/link';
import ThesisPanel from '../thesis-panel';

export default function Workspace() {
  return <>
    <header className="header"><div className="shell header-content">
      <Link href="/" className="brand">v0cap</Link>
      <nav aria-label="Workspace"><Link href="/#recorded-round">Recorded round</Link></nav>
    </div></header>
    <main className="shell intro"><ThesisPanel /></main>
  </>;
}
