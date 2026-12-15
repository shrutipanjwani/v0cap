'use client';
import type { ArenaSimulation } from '@market-reps/arena-contract';
import Link from 'next/link';
import SimulationLandscape, { activeRun } from './simulation-landscape';
import LandingMarkets from './landing-markets';
import { StrategyTemplates } from './strategy-templates';
import { usePublicSimulations } from './use-public-simulations';

export default function SimulationHome({ initial, children, guide, recorded, recordedMarket }: {
  initial?:ArenaSimulation[]; children: React.ReactNode; guide: React.ReactNode; recorded: React.ReactNode; recordedMarket: string;
}) {
  const { published, status } = usePublicSimulations(initial);
  const listed = published.filter(r=>r.mode !== 'Replay');
  const named = listed.filter(r=>!r.privateScore);
  const live = listed.filter(activeRun);
  const liveNamed = named.filter(activeRun);
  const displayed = liveNamed.length ? liveNamed : named;
  const stats = [
    ['Running now', live.length],
    ['Public simulations', listed.length],
    ['Public agents', new Set(live.flatMap((r) => (r.agent ? [r.agent.id] : []))).size],
    ['Closed paper trades', listed.reduce((n, r) => n + r.trades, 0)],
  ] as const;
  return (
    <main className="simulation-index">
      <section id="simulations" aria-label="Strategy arena" className="activity">
        {displayed.length ? <>
        <SimulationLandscape rows={displayed} feedStatus={status} />
        <div className="activity-stats">
          {stats.map(([label, value]) => (
            <div key={label}>
              <strong>{value.toLocaleString('en-US')}</strong>
              <span>{label}</span>
            </div>
          ))}
          <Link href="/arena" className="runs-jump">All simulations</Link>
        </div>
        </> : recorded}
      </section>
      <div className="landing-research">
        <LandingMarkets recordedMarket={recordedMarket} />
        {children}
      </div>
      <StrategyTemplates />
      {guide}
    </main>
  );
}
