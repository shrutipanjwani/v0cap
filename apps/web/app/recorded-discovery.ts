import type { RecordedRound } from '@market-reps/arena-contract';
import tape from './recorded-round.json';

export const recorded = tape as RecordedRound;
export const comparisonPath = '/arena?replay=recorded-sol';
export const recordedPath = (at:number) => comparisonPath + '&decision=' + at;
export const currency = (n:number) => n.toLocaleString('en-US',{style:'currency',currency:'USD'});
export const clock = (at:number) => new Date(at).toISOString().slice(11,19) + ' UTC';
export const recordedEvents = recorded.comparisons.flatMap(w => {
  const [control, gate] = w.sides;
  const check = gate.decision.conditionEvidence?.conditions.find(c => c.metric === 'cross_venue_basis_range_bps' && !c.passed);
  if (!w.at || !control.decision.entry?.filledSol || gate.decision.result !== 'flat' || check?.observed == null) return [];
  return [{at:w.at, observed:check.observed, limit:check.threshold, net:control.decision.netPnlUsd, href:recordedPath(w.at)}];
});

export function recordedDifference() {
  return (recorded.variants[1].netPnlUsd ?? 0) - (recorded.variants[0].netPnlUsd ?? 0);
}
