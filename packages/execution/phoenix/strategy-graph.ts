import { labMetrics } from '../../arena-contract/lab-metrics.ts';
import { labVariantRef, type LabDraft } from '../../arena-contract/strategy-lab.ts';
import type { SignalReading } from '../../arena-contract/recorded-round.ts';
import { breakoutGraphVersion, bidDepthNodeId, midpointNodeId, phoenixSignalGraphVersion, type PhoenixSignalGraph, type SignalNode } from './signal-graph.ts';

function baseGates(draft: LabDraft) {
  const gate = (node: SignalNode, name: string, unit: SignalReading['unit'], threshold: number,
    operator: 'gte' | 'lte' = 'gte', source = 'Phoenix book') => ({ node, name, source, unit, threshold, operator });
  const momentum = (threshold: number) => gate({ id: midpointNodeId(4_000), op: 'midpoint-return-bps', lookbackMs: 4_000 }, '4s midpoint return', 'bps', threshold);
  switch (draft.kind) {
    case 'momentum': return [momentum(draft.threshold)];
    case 'breakout': return draft.lookbackMs ? [] : [gate({ id: 'breakout-bps', op: 'change-bps', value: 'mid-now', reference: 'prior-high' }, 'Change above 8s high', 'bps', draft.threshold)];
    case 'rebound': return [
      gate({ id: 'pullback-bps', op: 'change-bps', value: 'mid-1s', reference: 'mid-5s' }, '4s pullback', 'bps', -draft.threshold, 'lte'),
      gate({ id: 'rebound-bps', op: 'change-bps', value: 'mid-now', reference: 'mid-1s' }, '1s rebound', 'bps', 0.5)];
    case 'imbalance': return [
      gate({ id: bidDepthNodeId, op: 'bid-depth-share-pct', levels: 5 }, 'Bid share of top-five depth', '%', draft.direction==='short'?Number((100-draft.threshold).toFixed(8)):draft.threshold, draft.direction==='short'?'lte':'gte'),
      gate({ id: 'spread-from-bid', op: 'spread-from-bid-bps' }, 'Spread from best bid', 'bps', 8, 'lte')];
    case 'flow': case 'momentum-flow': return [
      ...(draft.kind === 'momentum-flow' ? [momentum(2)] : []),
      gate({ id: 'volume-20s', op: 'recorded-metric', metric: 'taker_volume_usd', lookbackMs: 20_000 }, '20s taker volume', 'USD', 1_000, 'gte', 'Phoenix fills'),
      gate({ id: 'buy-share-20s', op: 'base-flow-buy-share-20s' }, '20s taker buy share', '%', draft.threshold, 'gte', 'Phoenix fills')];
  }
}

export function labGateReadings(draft: LabDraft, graph: PhoenixSignalGraph) {
  const base = baseGates(draft).map(({ node, ...rule }) => ({ ...rule, input: node.id }));
  const filters = (draft.conditions ?? []).map((rule, index) => {
    const gate = graph.nodes.find(node => node.id === graph.outputs[0].conditions[index]);
    if (gate?.op !== 'threshold') throw new Error('Missing frozen signal threshold.');
    const { name, unit, source } = labMetrics[rule.metric];
    return { name: name + (rule.lookbackMs ? ` (${rule.lookbackMs / 1000}s)` : ''), unit, source,
      threshold: gate.threshold, operator: gate.operator, input: gate.input };
  });
  return [...base, ...filters];
}

export function buildPhoenixStrategyGraph(drafts: readonly LabDraft[]): PhoenixSignalGraph | undefined {
  if (!drafts.length) return;
  const composite = drafts.some(draft => draft.kind !== 'momentum');
  const midpoint = midpointNodeId(4_000);
  const nodes: SignalNode[] = composite ? [] : [{ id: midpoint, op: 'midpoint-return-bps', lookbackMs: 4_000 },
    { id: bidDepthNodeId, op: 'bid-depth-share-pct', levels: 5 }];
  const extended = drafts.some(draft => draft.conditions?.some(rule => rule.metric !== 'bid_depth_share_pct'));
  function add(node: SignalNode) {
    if (!nodes.some(current => current.id === node.id)) nodes.push(node);
  }
  const outputs = drafts.map((draft, index) => {
    let base = `rule-${index}-${draft.kind}`;
    if (draft.kind === 'rebound' || (draft.kind === 'breakout' && !draft.lookbackMs)) add({ id: 'mid-now', op: 'midpoint-lots', agoMs: 0 });
    if (draft.kind === 'breakout' && !draft.lookbackMs) add({ id: 'prior-high', op: 'prior-midpoint-high-8s' });
    if (draft.kind === 'rebound') {
      add({ id: 'mid-1s', op: 'midpoint-lots', agoMs: 1000 });
      add({ id: 'mid-5s', op: 'midpoint-lots', agoMs: 5000 });
    }
    if (draft.lookbackMs === 900_000) {
      base = 'breakout-15m';
      add({id:base, op:'prior-high-breakout-15m'});
    }
    const gates = baseGates(draft);
    const inputs = gates.map(({ node, threshold, operator }, i) => {
      add(node);
      const id = gates.length === 1 ? base : base + '-' + i;
      add({ id, op: 'threshold', input: node.id, operator, threshold });
      return id;
    });
    if (inputs.length > 1) add({ id: base, op: 'all', inputs });
    const conditions = (draft.conditions ?? []).map((rule, i) => {
      const id = `rule-${index}-depth-${i}`;
      let input = bidDepthNodeId;
      if (rule.metric === 'bid_depth_share_pct') add({ id: bidDepthNodeId, op: 'bid-depth-share-pct', levels: 5 });
      else {
        input = 'metric-' + rule.metric + (rule.lookbackMs ? '-' + rule.lookbackMs : '');
        if (!nodes.some(node => node.id === input)) nodes.push({ id: input, op: 'recorded-metric', metric: rule.metric,
          ...(rule.lookbackMs && { lookbackMs: rule.lookbackMs }) });
      }
      nodes.push({ id, op: 'threshold', input, operator: rule.operator, threshold: rule.threshold });
      return id;
    });
    const entry = conditions.length ? `rule-${index}-entry` : base;
    if (conditions.length) nodes.push({ id: entry, op: 'all', inputs: [base, ...conditions] });
    return { reference: labVariantRef(draft), base, conditions, entry };
  });
  return { version: drafts.some(d => d.lookbackMs) ? breakoutGraphVersion : composite ? 'v0cap-phoenix-signal-graph-v3' : extended ? 'v0cap-phoenix-signal-graph-v2' : phoenixSignalGraphVersion, nodes, outputs };
}
