import { labMetrics } from '../../arena-contract/lab-metrics.ts';
import type { LabMetricQuery } from '../../arena-contract/lab-metrics.ts';
import { document } from '../artifacts.ts';
import { sha256 } from '../order-evidence.ts';
import { bidDepthSharePct, midpointReturnBps } from './directional-signals.ts';
import type { BookSnapshot } from './market.ts';

export const phoenixSignalGraphVersion = 'v0cap-phoenix-signal-graph-v1';
export const midpointNodeId = (lookbackMs: number) => `mid-return-${lookbackMs}ms`;
export const bidDepthNodeId = 'bid-depth-5-levels';

export type SignalNode = { id: string } & (
  { op: 'midpoint-return-bps'; lookbackMs: number } | { op: 'bid-depth-share-pct'; levels: 5 } |
  ({ op: 'recorded-metric' } & LabMetricQuery) | { op: 'threshold'; input: string; operator: 'gte' | 'lte'; threshold: number } | { op: 'all'; inputs: string[] });
export type PhoenixSignalGraph = { version: typeof phoenixSignalGraphVersion | 'v0cap-phoenix-signal-graph-v2'; nodes: SignalNode[];
  outputs: { reference: string; base: string; conditions: string[]; entry: string }[] };
type Value = number | boolean | null;

export function compilePhoenixSignalGraph(graph: PhoenixSignalGraph) {
  if ((graph.version !== phoenixSignalGraphVersion && graph.version !== 'v0cap-phoenix-signal-graph-v2') || !graph.nodes.length || !graph.outputs.length) throw new Error('Unsupported Phoenix signal graph.');
  const nodes = new Map<string, SignalNode>();
  const boolean = (id: string) => ['threshold', 'all'].includes(nodes.get(id)?.op ?? '');
  for (const node of graph.nodes) {
    if (!node.id || nodes.has(node.id)) throw new Error('Signal graph node IDs must be unique.');
    switch (node.op) {
      case 'midpoint-return-bps':
        if (!Number.isSafeInteger(node.lookbackMs) || node.lookbackMs < 1_000 || node.lookbackMs > 300_000) throw new Error('Invalid midpoint lookback.');
        break;
      case 'bid-depth-share-pct':
        if (node.levels !== 5) throw new Error('Invalid depth level count for this graph version.');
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
    observe?: (query: LabMetricQuery) => number | undefined) {
    const values: Record<string, Value> = Object.create(null);
    for (const node of frozen.nodes) {
      switch (node.op) {
        case 'midpoint-return-bps': values[node.id] = midpointReturnBps(book, referenceAt(node.lookbackMs)) ?? null; break;
        case 'bid-depth-share-pct': values[node.id] = bidDepthSharePct(book) ?? null; break;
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
