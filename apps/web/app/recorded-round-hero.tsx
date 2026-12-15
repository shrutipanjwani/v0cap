import Link from 'next/link';
import type { ArenaSimulation, RecordedRound } from '@market-reps/arena-contract';
import SimulationLandscape from './simulation-landscape';

export default function RecordedRoundHero({ round }: { round: RecordedRound }) {
  const rows: ArenaSimulation[] = round.variants.map((variant, index) => ({
    id: round.tapeId + '-' + index, label: variant.name, market: round.instrument.symbol,
    mode: 'Replay', cohort: round.tapeId, status: 'Recorded', curve: variant.cumulativeUsd,
    pnl: variant.netPnlUsd, trades: variant.closed, drawdown: variant.drawdownUsd, funding: false, eligible: false,
  }));
  const skipped = round.comparisons.filter(({ sides: [base, gate] }) =>
    (base.decision.entry?.filledSol ?? 0) > 0 && gate.decision.result === 'flat' &&
    gate.decision.conditionEvidence?.conditions.some(rule => rule.metric === 'cross_venue_basis_range_bps' && !rule.passed));
  const stats = [
    ['Recorded strategies', rows.length],
    ['Filled paper entries', round.variants.reduce((total, variant) => total + variant.fills, 0)],
    ['CoinGecko gate skips', skipped.length],
    ['Closed paper trades', rows.reduce((total, run) => total + run.trades, 0)],
  ] as const;
  return <>
    <SimulationLandscape rows={rows} feedStatus="recorded" />
    <div className="activity-stats">
      {stats.map(([label, value]) => <div key={label}><strong>{value}</strong><span>{label}</span></div>)}
      <Link href="/arena" className="runs-jump">All simulations</Link>
    </div>
  </>;
}
