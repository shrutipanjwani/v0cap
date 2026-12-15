import { dispersionDemo } from '@market-reps/arena-contract';
import { dispersionReplay } from '../services/api/src/dispersion-replay.ts';
import { parsePerpStrategySpec } from '../services/api/src/strategy-evaluation.ts';
import settings from '../services/api/perp-strategy-example.json' with { type: 'json' };

const { run, ledger } = dispersionReplay(dispersionDemo, parsePerpStrategySpec(settings));
const split = ledger.entries.findLast(({ changes }) =>
  changes.intents.some(order => order.leg === 'entry') &&
  changes.decisions.some(decision => decision.action.startsWith('Price dispersion above ')),
);

console.log('Controlled SOL-PERP replay · simulated inputs · $%d paper per strategy', run.notionalUsd);
if (split) {
  console.log('First disagreement at packet %d', split.sequence);
  console.table(split.changes.decisions.map(({ reference, dispersionBps, action }) => ({
    strategy: reference,
    observedBps: dispersionBps?.toFixed(2),
    decision: action,
  })));
}

console.log('Full replay · USD after fees');
console.table(run.summary.variants.map(({ name, closed, feesUsd, netUsd, reference }) => ({
  strategy: name,
  closed,
  fees: feesUsd.toFixed(2),
  net: netUsd?.toFixed(2),
  vsOriginal: run.attribution.find(row => row.reference === reference)?.closedDifferenceUsd.toFixed(2),
})));
