import { labMetrics } from '../../arena-contract/lab-metrics.ts';
import type { LabMetricQuery } from '../../arena-contract/lab-metrics.ts';
import { document } from '../artifacts.ts';
import { sha256 } from '../order-evidence.ts';
import { priceForSize } from './price-for-size.ts';
import { midpoint } from './displayed-fill.ts';
import { bidDepthSharePct, midpointReturnBps } from './directional-signals.ts';
import type { BookSnapshot } from './market.ts';

export const breakoutGraphVersion = 'v0cap-phoenix-breakout-graph-v1';
export const phoenixSignalGraphVersion = 'v0cap-phoenix-signal-graph-v1';
export const midpointNodeId = (lookbackMs: number) => `mid-return-${lookbackMs}ms`;
export const bidDepthNodeId = 'bid-depth-5-levels';

export type BreakoutWindow = {
  at: number;
  bars: readonly { at: number; high: number }[];
};

export type SignalNode = { id: string } & (
  { op: 'prior-high-breakout-15m' } |
  { op: 'midpoint-return-bps'; lookbackMs: number } | { op: 'bid-depth-share-pct'; levels: 5 } |
  { op: 'midpoint-lots'; agoMs: number } | { op: 'prior-midpoint-high-8s' } |
  { op: 'change-bps'; value: string; reference: string } | { op: 'spread-from-bid-bps' } |
  { op: 'base-flow-buy-share-20s' } | { op: 'price-for-size-usd'; side: 'buy' | 'sell'; baseLots: string; tickSize: number; baseLotsDecimals: number } |
  ({ op: 'recorded-metric' } & LabMetricQuery) | { op: 'threshold'; input: string; operator: 'gte' | 'lte'; threshold: number } | { op: 'all'; inputs: string[] });
export type PhoenixSignalGraph = { version: typeof phoenixSignalGraphVersion | 'v0cap-phoenix-signal-graph-v2' | 'v0cap-phoenix-signal-graph-v3' | 'v0cap-phoenix-signal-graph-v4' | typeof breakoutGraphVersion; nodes: SignalNode[];
  outputs: { reference: string; base: string; conditions: string[]; entry: string }[] };
type Value = number | boolean | null;

export function* priorWindowBooks<T>(rows: readonly T[], at: number, lookbackMs: number,
  time: (row: T) => number, select: (row: T) => BookSnapshot | undefined) {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (time(rows[mid]) < at - lookbackMs) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < rows.length && time(rows[i]) < at; i++) {
    const book = select(rows[i]);
    if (book) yield book;
  }
}

function midLots(book: BookSnapshot | undefined) {
  const price = book && midpoint(book);
  return price && price > 0n ? Number(price) : null;
}

export function compilePhoenixSignalGraph(graph: PhoenixSignalGraph) {
  if ((graph.version !== phoenixSignalGraphVersion && graph.version !== 'v0cap-phoenix-signal-graph-v2' && graph.version !== 'v0cap-phoenix-signal-graph-v3' && graph.version !== 'v0cap-phoenix-signal-graph-v4' && graph.version !== breakoutGraphVersion) || !graph.nodes.length || !graph.outputs.length) throw new Error('Unsupported Phoenix signal graph.');
  const nodes = new Map<string, SignalNode>();
  const boolean = (id: string) => ['threshold', 'all', 'prior-high-breakout-15m'].includes(nodes.get(id)?.op ?? '');
  for (const node of graph.nodes) {
    if (!node.id || nodes.has(node.id)) throw new Error('Signal graph node IDs must be unique.');
    switch (node.op) {
      case 'prior-high-breakout-15m':
        if (graph.version !== breakoutGraphVersion) throw new Error('Unsupported breakout graph version.');
        break;
      case 'midpoint-return-bps':
        if (!Number.isSafeInteger(node.lookbackMs) || node.lookbackMs < 1_000 || node.lookbackMs > 300_000) throw new Error('Invalid midpoint lookback.');
        break;
      case 'price-for-size-usd':
        if (graph.version !== 'v0cap-phoenix-signal-graph-v4' || !['buy', 'sell'].includes(node.side) ||
            !/^[1-9]\d{0,18}$/.test(node.baseLots) || !Number.isSafeInteger(node.tickSize) || node.tickSize < 1 ||
            !Number.isInteger(node.baseLotsDecimals) || node.baseLotsDecimals < 0 || node.baseLotsDecimals > 6)
          throw new Error('Invalid price-for-size node or market units.');
        break;
      case 'bid-depth-share-pct':
        if (node.levels !== 5) throw new Error('Invalid depth level count for this graph version.');
        break;
      case 'midpoint-lots': case 'prior-midpoint-high-8s': case 'spread-from-bid-bps': case 'base-flow-buy-share-20s': case 'change-bps':
        if (graph.version !== 'v0cap-phoenix-signal-graph-v3' && graph.version !== 'v0cap-phoenix-signal-graph-v4') throw new Error('Signal requires graph version 3.');
        if (node.op === 'midpoint-lots' && (!Number.isSafeInteger(node.agoMs) || node.agoMs < 0 || node.agoMs > 300_000)) throw new Error('Invalid midpoint offset.');
        if (node.op === 'change-bps' && ![node.value, node.reference].every(id => nodes.has(id) && !boolean(id))) throw new Error('Change requires two earlier numeric nodes.');
        break;
      case 'recorded-metric': {
        const metric = Object.hasOwn(labMetrics, node.metric) && labMetrics[node.metric];
        if (graph.version === phoenixSignalGraphVersion || !metric ||
            (node.lookbackMs !== undefined && !(metric.lookbacksMs as readonly number[]).includes(node.lookbackMs))) throw new Error('Unsupported graph metric or lookback.');
        break;
      }
      case 'threshold':
        if (!nodes.has(node.input) || boolean(node.input) || !Number.isFinite(node.threshold) || !['gte', 'lte'].includes(node.operator)) {
          throw new Error('A signal threshold needs an earlier numeric node and valid operator.');
        }
        break;
      case 'all':
        if (!node.inputs.length || !node.inputs.every(boolean)) throw new Error('A signal gate needs earlier boolean nodes.');
        break;
      default: throw new Error('Unknown Phoenix signal operator.');
    }
    nodes.set(node.id, node);
  }
  if (new Set(graph.outputs.map(output => output.reference)).size !== graph.outputs.length ||
      graph.outputs.some(output => !output.reference || ![output.base, output.entry, ...output.conditions].every(boolean))) {
    throw new Error('Signal graph outputs must have unique strategy references and valid gates.');
  }
  const frozen: PhoenixSignalGraph = JSON.parse(document(graph));
  return { hash: sha256(document(frozen)), evaluate(book: BookSnapshot, referenceAt: (lookbackMs: number) => BookSnapshot | undefined,
    observe?: (query: LabMetricQuery) => number | undefined, priorWindow?: (lookbackMs: number) => Iterable<BookSnapshot>, window?: BreakoutWindow) {
    const values: Record<string, Value> = Object.create(null);
    for (const node of frozen.nodes) {
      switch (node.op) {
        case 'prior-high-breakout-15m': {
          const bars = window?.bars.slice(-15);
          const mid = midLots(book);
          const start = window && Math.floor(window.at / 60_000) * 60_000 - 15 * 60_000;
          values[node.id] = mid !== null && bars?.length === 15 &&
            bars.every((bar, i) => bar.at === start! + i * 60_000 && Number.isFinite(bar.high) && bar.high > 0)
            ? mid / 1e6 > Math.max(...bars.map(bar => bar.high)) : null;
          break;
        }
        case 'price-for-size-usd': values[node.id] = priceForSize(book, node.side, BigInt(node.baseLots), node)?.vwapUsd ?? null; break;
        case 'midpoint-return-bps': values[node.id] = midpointReturnBps(book, referenceAt(node.lookbackMs)) ?? null; break;
        case 'bid-depth-share-pct': values[node.id] = bidDepthSharePct(book) ?? null; break;
        case 'midpoint-lots': values[node.id] = midLots(node.agoMs ? referenceAt(node.agoMs) : book); break;
        case 'prior-midpoint-high-8s': {
          let high = midLots(referenceAt(8_000));
          if (high === null || !priorWindow || [2_000, 4_000, 6_000].some(ago => midLots(referenceAt(ago)) === null)) high = null;
          else for (const previous of priorWindow(8_000)) high = Math.max(high, midLots(previous) ?? 0);
          values[node.id] = high;
          break;
        }
        case 'change-bps': {
          const a = values[node.value], b = values[node.reference];
          values[node.id] = typeof a === 'number' && typeof b === 'number' && b > 0 ? (a - b) / b * 10_000 : null;
          break;
        }
        case 'spread-from-bid-bps': {
          const bid = book.bids[0]?.[0], ask = book.asks[0]?.[0];
          values[node.id] = bid && ask ? (ask - bid) / bid * 10_000 : null;
          break;
        }
        case 'base-flow-buy-share-20s': {
          if (midLots(book) === null) { values[node.id] = null; break; }
          const share = observe?.({ metric: 'taker_buy_share_pct', lookbackMs: 20_000 });
          values[node.id] = share ?? (observe?.({ metric: 'taker_volume_usd', lookbackMs: 20_000 }) === 0 ? 0 : null);
          break;
        }
        case 'recorded-metric': {
          const observed = observe?.(node);
          values[node.id] = typeof observed === 'number' && Number.isFinite(observed) ? observed : null;
          break;
        }
        case 'threshold': {
          const value = values[node.input];
          values[node.id] = typeof value !== 'number' ? null : node.operator === 'gte' ? value >= node.threshold : value <= node.threshold;
          break;
        }
        case 'all': {
          const inputs = node.inputs.map(input => values[input]);
          values[node.id] = inputs.includes(null) ? null : inputs.every(value => value === true);
          break;
        }
      }
    }
    const outputs = frozen.outputs.map(({ reference, base, entry }) => ({ reference,
      base: values[base] as boolean | null, passes: values[entry] as boolean | null,
      blocked: values[base] === true && values[entry] === false }));
    return { values, outputs };
  } };
}
