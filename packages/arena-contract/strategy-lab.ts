import type { CrossVenuePerpContext, PerpStrategySpec, StrategyFill } from './strategy-replay.ts';

export const labSignals = {
  momentum: { name: 'Momentum', threshold: 2, min: 0.1, max: 100, step: 0.1, unit: 'bps' },
  rebound: { name: 'Pullback rebound', threshold: 2, min: 0.1, max: 100, step: 0.1, unit: 'bps' },
  breakout: { name: 'Range breakout', threshold: 0.5, min: 0.1, max: 50, step: 0.1, unit: 'bps' },
  imbalance: { name: 'Book imbalance', threshold: 65, min: 51, max: 95, step: 1, unit: '%' },
  flow: { name: 'Taker buy pressure', threshold: 60, min: 51, max: 99, step: 1, unit: '%' },
  'momentum-flow': { name: 'Momentum + perp flow', threshold: 60, min: 51, max: 99, step: 1, unit: '%' },
} as const;

export type LabKind = keyof typeof labSignals;
export const starterLabKinds = ['momentum', 'rebound', 'breakout', 'imbalance', 'flow'] as const satisfies readonly LabKind[];
export type LabDraft = { kind: LabKind; threshold: number };
export type LabDecision = { kind: LabKind; result: 'closed' | 'flat' | 'unscored'; reason: string; netPnlUsd: number | null; feesUsd: number; entry: StrategyFill | null; exit: StrategyFill | null; remainingExposureSol?: number };
export type LabReport = {
  protocol: 'strategy-lab-replay-v1';
  tapeId: string;
  commitment: string;
  lockedAt: number;
  market: 'SOL-PERP';
  startedAt: number;
  windowMs: number;
  bookMaxAgeMs: 1000;
  comparableWindows: number;
  context: CrossVenuePerpContext;
  windows: { startAt: number; comparable: boolean; observations: number; decisions: LabDecision[] }[];
  series: { draft: LabDraft; cumulativeUsd: number[]; netPnlUsd: number | null; drawdownUsd: number | null; feesUsd: number; closed: number; flat: number }[];
};

export type ThesisVariant = { name: string; draft: LabDraft };
export type ThesisTrial = {
  id: string;
  status: 'recording' | 'complete' | 'failed';
  lockedAt: number;
  endsAt: number;
  commitment: string;
  variants: (ThesisVariant & { ruleFingerprint?: string; rulePayload?: string })[];
  execution?: PerpStrategySpec & { bookMaxAgeMs: 1000 };
  report?: LabReport;
  error?: string;
};

export function labRulePayload({ kind, threshold }: LabDraft) {
  return { protocol: 'sol-perp-entry-rule-v1', market: 'SOL-PERP', kind, threshold } as const;
}

export function remainingLabExposure(decision: LabDecision) {
  return decision.remainingExposureSol ?? Math.max(0, (decision.entry?.filledSol ?? 0) - (decision.exit?.filledSol ?? 0));
}

export function summarizeLabExecution(report: LabReport, kind: LabKind) {
  const summary = { pricedEntries: 0, requestedSol: 0, filledSol: 0, partialEntries: 0, noLiquidityEntries: 0, residualWindows: 0, maxResidualSol: 0 };
  for (const window of report.windows) {
    const decision = window.decisions.find(row => row.kind === kind);
    if (!decision?.entry) continue;
    const { requestedSol, filledSol } = decision.entry;
    summary.pricedEntries++;
    summary.requestedSol += requestedSol;
    summary.filledSol += filledSol;
    if (filledSol === 0) summary.noLiquidityEntries++;
    else if (filledSol < requestedSol) summary.partialEntries++;
    const remaining = remainingLabExposure(decision);
    if (remaining > 0) summary.residualWindows++;
    summary.maxResidualSol = Math.max(summary.maxResidualSol, remaining);
  }
  return summary;
}
export type Thesis = {
  id: string;
  title: string;
  notionalUsd: number;
  version: number;
  variants: ThesisVariant[];
  updates: { version: number; at: number; message: string }[];
  replay?: { variants: ThesisVariant[]; report: LabReport };
  trial?: ThesisTrial;
  previousTrial?: ThesisTrial;
};

export type ReadinessCheck = {
  id: string;
  label: string;
  observed: number | null;
  target: number;
  unit: 'count' | 'hours' | 'fraction' | 'usd';
  requirement: 'at-least' | 'at-most' | 'above';
  passed: boolean;
};
export type CapitalReadiness = {
  policy: 'forward-capital-v1';
  evidenceId: string;
  trialId: string | null;
  notionalUsd: number;
  completedSessions: number;
  windows: number;
  comparableWindows: number;
  sessions: { lockedAt: number; commitment: string; tapeId: string; comparableWindows: number; windows: number }[];
  variants: { name: string; kind: LabKind; ruleFingerprint: string; status: 'building-evidence' | 'paper-qualified'; checks: ReadinessCheck[] }[];
  fundingBlockers: string[];
  devnetSettlement?: DevnetSettlementReceipt;
};
export type PrivacyRingsStatus = {
  cluster: 'devnet';
  status: 'verified' | 'unavailable' | 'mismatch';
  checkedAt: number;
  slot: number | null;
  program: string;
  registry: string;
  stateTree: string;
  solInterface: string;
  settlement?: DevnetSettlementReceipt;
};

export type DevnetSettlementLeg = { signature: string; slot: number; feeLamports: number; publicDeltaLamports: number; interfaceDeltaLamports: number };
export type DevnetSettlementReceipt = {
  protocol: 'v0cap-privacy-rings-devnet-v1';
  cluster: 'devnet';
  wallet: string;
  deposit: DevnetSettlementLeg;
  withdrawal: DevnetSettlementLeg;
  shieldedAfterDepositLamports: number;
  shieldedAfterWithdrawLamports: number;
};

export type PhoenixDevnetDestination = {
  cluster: 'devnet';
  status: 'verified' | 'absent' | 'unavailable' | 'collateral-disabled';
  slot: number | null;
  program: string;
  configuration: string;
  trader?: string;
  accountedLamports?: string;
};

export type DevnetReleaseTerms = {
  nonce: string;
  expiresAt: number;
  thesisId: string;
  trialCommitment: string;
  ruleFingerprint: string;
  evidenceId: string;
  policy: CapitalReadiness['policy'];
  cluster: 'devnet';
  genesis: string;
  fundingLamports: number;
  wallet: string;
  phoenixProgram: string;
  phoenixTrader: string;
  ringsProgram: string;
};

export type DevnetReleaseReview = {
  destination: PhoenixDevnetDestination;
  blockers: string[];
  terms?: DevnetReleaseTerms;
  message?: string;
};

export function describeLabRule(draft: LabDraft) {
  switch (draft.kind) {
    case 'momentum': return `Enter when the midpoint gains ${draft.threshold} bps in 4s.`;
    case 'rebound': return `Enter after a ${draft.threshold} bps pullback over 4s followed by a 0.5 bps rebound in 1s.`;
    case 'breakout': return `Enter ${draft.threshold} bps above the previous 8s midpoint high.`;
    case 'imbalance': return `Enter when bids exceed ${draft.threshold}% of visible top-five depth and the spread is at most 8 bps.`;
    case 'flow': return `Enter when buys reach ${draft.threshold}% of Phoenix taker flow, with at least $1,000 filled over 20s.`;
    case 'momentum-flow': return `Enter when the midpoint gains 2 bps in 4s and buys reach ${draft.threshold}% of Phoenix taker flow, with at least $1,000 filled over 20s.`;
  }
}
