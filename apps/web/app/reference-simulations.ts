import type { ArenaSimulation } from '@market-reps/arena-contract';
import sample from './recorded-round.json';

export const referenceSimulations: ArenaSimulation[] = sample.variants.map((v, i) => ({
  id: 'example-' + i,
  label: v.name,
  mode: 'Replay',
  market: sample.instrument.symbol,
  cohort: 'reference',
  status: v.fills ? 'Recorded' : 'No entries',
  curve: v.cumulativeUsd,
  pnl: v.fills ? v.netPnlUsd : null,
  drawdown: v.drawdownUsd,
  trades: v.closed,
  funding: false,
  eligible: false,
}));
