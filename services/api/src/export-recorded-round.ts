import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { crossVenueBasisMetric, labRulePayload } from '@market-reps/arena-contract';
import type { DecisionTrace, LabDraft, RecordedRound } from '@market-reps/arena-contract';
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
const rulesHash = hash({ spec, rules: drafts.map(labRulePayload) });
const ruleHashes = drafts.map(draft => hash(labRulePayload(draft)));
const traces = new Map<number, Map<number, DecisionTrace[]>>();
const report = replay.evaluate(drafts, rulesHash, 0, undefined, (window, variant, decisions) => {
  const variants = traces.get(window) ?? new Map<number, DecisionTrace[]>();
  variants.set(variant, decisions);
  traces.set(window, variants);
});

const events: RecordedRound['events'] = [];
report.windows.forEach((window, index) => {
  window.decisions.forEach((decision, variant) => {
    for (const trace of traces.get(window.startAt)?.get(variant) ?? []) {
      const order = trace.order;
      const partial = order && order.fill.filledSol > 0 && order.fill.filledSol < order.fill.requestedSol;
      if (order?.side === 'sell' && !partial) continue;
      const outcome = order ? (partial ? 'partial' : order.fill.filledSol ? 'filled' : 'unfilled') :
        decision.result === 'unscored' ? 'unpriced' : 'skipped';
      events.push({ id: `${index}-${variant}-${order?.side ?? 'signal'}`, variant, window: index, outcome,
        ruleHash: ruleHashes[variant], reason: decision.reason, trace });
    }
  });
});

if (!events.some(event => event.outcome === 'partial') || !events.some(event => event.outcome === 'skipped' &&
  event.trace.signals.filter(reading => reading.source.startsWith('Phoenix')).every(reading => reading.passed) &&
  event.trace.signals.some(reading => reading.source.startsWith('CoinGecko') && !reading.passed))) {
  throw new Error('The demo needs an observed partial fill and a CoinGecko-gated decision.');
}

const round: RecordedRound = {
  instrument: { symbol: report.market, venue: 'Phoenix', base: 'SOL', quote: 'USD' },
  tapeId: report.tapeId, rulesHash, startedAt: report.startedAt,
  endedAt: replay.endedAt,
  comparableWindows: report.comparableWindows, totalWindows: report.windows.length,
  notionalUsd: spec.notionalUsd, bookMaxAgeMs: report.bookMaxAgeMs, context: report.context,
  variants: report.series.map(({ netPnlUsd, drawdownUsd, closed, cumulativeUsd }, index) => ({
    name: names[index], netPnlUsd, drawdownUsd, closed, cumulativeUsd,
    fills: events.filter(event => event.variant === index && event.trace.order?.side === 'buy' && event.trace.order.fill.filledSol > 0).length,
  })),
  events: events.sort((left, right) => (left.trace.order?.fill.arrivalAt ?? left.trace.at) - (right.trace.order?.fill.arrivalAt ?? right.trace.at)),
};

process.stdout.write(JSON.stringify(round) + '\n');
