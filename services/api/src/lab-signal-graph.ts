import { labVariantRef } from '@market-reps/arena-contract';
import type { LabDraft } from '@market-reps/arena-contract';
import { bidDepthNodeId, midpointNodeId, phoenixSignalGraphVersion } from '@market-reps/execution/phoenix';
import type { PhoenixSignalGraph, SignalNode } from '@market-reps/execution/phoenix';

export function buildLabSignalGraph(drafts: readonly LabDraft[]): PhoenixSignalGraph | undefined {
  if (!drafts.length || drafts.some(draft => draft.kind !== 'momentum' || draft.conditions?.some(rule => rule.metric !== 'bid_depth_share_pct'))) return;
  const midpoint = midpointNodeId(4_000);
  const nodes: SignalNode[] = [{ id: midpoint, op: 'midpoint-return-bps', lookbackMs: 4_000 },
    { id: bidDepthNodeId, op: 'bid-depth-share-pct', levels: 5 }];
  const outputs = drafts.map((draft, index) => {
    const base = `rule-${index}-momentum`;
    nodes.push({ id: base, op: 'threshold', input: midpoint, operator: 'gte', threshold: draft.threshold });
    const conditions = (draft.conditions ?? []).map((rule, i) => {
      const id = `rule-${index}-depth-${i}`;
      nodes.push({ id, op: 'threshold', input: bidDepthNodeId, operator: rule.operator, threshold: rule.threshold });
      return id;
    });
    const entry = conditions.length ? `rule-${index}-entry` : base;
    if (conditions.length) nodes.push({ id: entry, op: 'all', inputs: [base, ...conditions] });
    return { reference: labVariantRef(draft), base, conditions, entry };
  });
  return { version: phoenixSignalGraphVersion, nodes, outputs };
}
