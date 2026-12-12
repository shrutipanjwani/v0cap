import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { crossVenueBasisMetric, labRulePayload } from '@market-reps/arena-contract';
import type { LabDraft, RecordedRound } from '@market-reps/arena-contract';
import { loadStrategyLab, parsePerpStrategySpec } from './strategy-evaluation.ts';

const folder = process.argv[2];
if (!folder || process.argv.length !== 3) throw new Error('Provide one completed public Phoenix recording directory.');

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const defaults = JSON.parse(await readFile(new URL('../perp-strategy-example.json', import.meta.url), 'utf8'));
const spec = parsePerpStrategySpec({ ...defaults, notionalUsd: 200_000 });
const names = ['Phoenix momentum', 'Momentum + CoinGecko'];
const drafts: LabDraft[] = [{ kind: 'momentum', threshold: 2 }, {
  kind: 'momentum', threshold: 2, variantId: 'coingecko-basis',
  conditions: [{ metric: crossVenueBasisMetric, operator: 'lte', threshold: 5 }],
}];
const replay = await loadStrategyLab(folder, spec);
const variants = drafts.map((draft, index) => ({ draft, name: names[index] }));
const rulesHash = hash({ spec, rules: drafts.map(draft => labRulePayload(draft)) });
const report = replay.evaluate(drafts, rulesHash, 0);
const comparisons = report.windows.map(window => replay.compareWindow(variants, window.startAt, 0, 1));

if (!comparisons.some(({ sides: [control, challenger] }) => {
  const entry = control.decision.entry;
  return control.signalPass && challenger.signalPass === false && entry && entry.filledSol > 0 && entry.filledSol < entry.requestedSol &&
    challenger.signals.some(reading => reading.source.startsWith('CoinGecko') && !reading.passed);
})) {
  throw new Error('The demo needs a shared tick showing a partial fill and a CoinGecko gate.');
}

const round: RecordedRound = {
  instrument: { symbol: report.market, venue: 'Phoenix', base: 'SOL', quote: 'USD' },
  tapeId: report.tapeId, rulesHash, startedAt: report.startedAt,
  endedAt: replay.endedAt,
  comparableWindows: report.comparableWindows, totalWindows: report.windows.length,
  notionalUsd: spec.notionalUsd, bookMaxAgeMs: report.bookMaxAgeMs, context: report.context,
  variants: report.series.map(({ netPnlUsd, drawdownUsd, closed, cumulativeUsd }, index) => ({
    name: names[index], netPnlUsd, drawdownUsd, closed, cumulativeUsd,
    fills: report.windows.filter(window => (window.decisions[index].entry?.filledSol ?? 0) > 0).length,
  })),
  comparisons,
};

process.stdout.write(JSON.stringify(round) + '\n');
