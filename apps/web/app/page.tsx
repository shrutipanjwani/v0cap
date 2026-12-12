import ArenaFunctions from './arena-functions';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { RecordedRound } from '@market-reps/arena-contract';
import RecordedRoundDemo from './recorded-round-demo';
import recordedRound from './recorded-round.json';
import './recorded-round.css';

export default async function Home({ searchParams }: { searchParams: Promise<{ skip?: string | string[] }> }) {
  const { skip } = await searchParams;
  if (typeof skip === 'string') redirect('/workspace?skip=' + encodeURIComponent(skip) + '#saved-thesis');
  return <div className="replay-home">
    <header className="replay-topbar">
      <div className="desk-width"><Link className="brand" href="/">v0cap</Link><ArenaFunctions /><Link className="round-nav" href="/workspace/fills">BTC execution replay ↗</Link></div>
    </header>
    <main className="desk-width">
      <section className="replay-intro" aria-labelledby="replay-title">
        <div>
          <h1 id="replay-title">Test your edge before you trade.</h1>
          <p>Compare strategies on recorded markets. See why they trade and what fills at your size.</p>
        </div>
        <div className="replay-paths"><Link className="replay-start" href="/workspace#saved-thesis">Test a strategy <span aria-hidden="true">↗</span></Link><Link href="/workspace?start=agent#saved-thesis">Use Claude Code or Codex</Link></div>
      </section>
      <RecordedRoundDemo round={recordedRound as RecordedRound} />
    </main>
  </div>;
}
