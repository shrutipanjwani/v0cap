import type { CrossVenuePerpContext, PerpStrategySpec, StrategyFill } from './strategy-replay.ts';
import { crossVenueBasisMetric, labMetricCatalogVersion, labMetrics } from './lab-metrics.ts';
import type { LabCondition } from './lab-metrics.ts';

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
export type LabDraft = { kind: LabKind; threshold: number; variantId?: string; conditions?: LabCondition[] };
export type LabDecision = { kind: LabKind; variantId?: string; result: 'closed' | 'flat' | 'unscored'; reason: string; netPnlUsd: number | null; feesUsd: number; entry: StrategyFill | null; exit: StrategyFill | null; remainingExposureSol?: number;
  conditionEvidence?: { observedAt: number; conditions: (LabCondition & { observed: number; passed: boolean })[] } };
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

export type ThesisVariant = { name: string; draft: LabDraft; hypothesis?: string };

export type SkipSelection = { commitment: string; windowStartAt: number; variantRef: string; roundId?: string };

export type SelectedSkip = {
  id: string;
  market: LabReport['market'];
  tapeId: string;
  commitment: string;
  roundId?: string;
  bookMaxAgeMs: LabReport['bookMaxAgeMs'];
  window: { startAt: number; endAt: number; observations: number; comparable: boolean };
  variant: { reference: string; name: string; rule: string; ruleFingerprint?: string };
  reason: string;
  conditionEvidence: LabDecision['conditionEvidence'] | null;
};
export type FundedOrder = {
  leg: 'entry' | 'exit';
  decisionAt: number;
  arrivalAt: number;
  requestedBaseLots: string | null;
  filledBaseLots: string;
  feeQuoteLots: string;
  notionalQuoteLots: string;
  slot: number | null;
  bookAgeMs: number | null;
};

export type FundedRoundWindow = {
  startAt: number;
  endAt: number;
  coveredObservations: number;
  ruleSkips: number;
  blockedCondition?: LabDecision['conditionEvidence'];
  skippedEntrySignals: number;
  openingPositionBaseLots: string;
  closingPositionBaseLots: string;
  orders: FundedOrder[];
  funding: { at: number; paymentQuoteLots: string; positionBaseLots: string; outsideBookTape: boolean }[];
  realizedNetQuoteLots: string;
};

export type FundedRoundVariant = {
  reference: string;
  ruleFingerprint: string;
  decisionLedgerSha256: string;
  fillLedgerSha256: string;
  fundingLedgerSha256: string;
  closedPositions: number;
  entryAttempts: number;
  pricedEntries: number;
  partialEntries: number;
  zeroFillEntries: number;
  requestedEntryBaseLots: string;
  filledEntryBaseLots: string;
  failedExits: number;
  endingPositionBaseLots: string;
  peakLeftoverBaseLots: string;
  realizedNetQuoteLots: string;
  realizedDrawdownQuoteLots: string;
  tradingFeesQuoteLots: string;
  fundingPaidQuoteLots: string;
  fundingReceivedQuoteLots: string;
  windows: FundedRoundWindow[];
};

export type FundedRound = {
  protocol: 'v0cap-funded-round-v1';
  evidenceId: string;
  trialCommitment: string;
  tapeId: string;
  fundingSourceSha256: string;
  bookTapeThrough: number;
  accountedThrough: number;
  quoteLotsPerUsd: string;
  baseLotsPerSol: string;
  variants: FundedRoundVariant[];
};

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

export type PrivateRounds = {
  version: number;
  latestId?: string;
  reviewedId?: string;
  history: { id: string; lockedAt: number; comparableWindows: number }[];
  round?: ThesisTrial & { execution: NonNullable<ThesisTrial['execution']>; report: LabReport };
  funded?: FundedRound;
  baselineFunded?: FundedRound;
  baseline?: PrivateRounds['round'];
};

export function labRulePayload({ kind, threshold, conditions }: LabDraft) {
  return conditions?.length
    ? { protocol: 'sol-perp-entry-rule-v2', market: 'SOL-PERP', kind, threshold,
      catalog: conditions.some(condition => condition.metric === crossVenueBasisMetric) ? labMetricCatalogVersion
        : conditions.some(condition => condition.metric === 'realized_volatility_bps' || condition.metric === 'mark_to_index_basis_bps')
          ? 'phoenix-sol-perp-metrics-v2' : 'phoenix-sol-perp-metrics-v1', conditions } as const
    : { protocol: 'sol-perp-entry-rule-v1', market: 'SOL-PERP', kind, threshold } as const;
}

export function labVariantRef({ kind, variantId }: Pick<LabDraft, 'kind' | 'variantId'>) {
  return variantId ? 'draft:' + variantId : kind;
}

export function remainingLabExposure(decision: LabDecision) {
  return decision.remainingExposureSol ?? Math.max(0, (decision.entry?.filledSol ?? 0) - (decision.exit?.filledSol ?? 0));
}

export function summarizeLabExecution(report: LabReport, reference: string) {
  const summary = { pricedEntries: 0, requestedSol: 0, filledSol: 0, partialEntries: 0, noLiquidityEntries: 0, residualWindows: 0, maxResidualSol: 0 };
  for (const window of report.windows) {
    const decision = window.decisions.find(row => labVariantRef(row) === reference);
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
  policy: 'forward-capital-v1' | 'forward-capital-v2';
  evidenceId: string;
  trialId: string | null;
  notionalUsd: number;
  completedSessions: number;
  windows: number;
  comparableWindows: number;
  awaitingFunding?: number;
  sessions: { lockedAt: number; commitment: string; tapeId: string; comparableWindows: number; windows: number; fundedEvidenceId?: string }[];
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

function describeBaseRule(draft: LabDraft) {
  switch (draft.kind) {
    case 'momentum': return `Enter when the midpoint gains ${draft.threshold} bps in 4s.`;
    case 'rebound': return `Enter after a ${draft.threshold} bps pullback over 4s followed by a 0.5 bps rebound in 1s.`;
    case 'breakout': return `Enter ${draft.threshold} bps above the previous 8s midpoint high.`;
    case 'imbalance': return `Enter when bids exceed ${draft.threshold}% of visible top-five depth and the spread is at most 8 bps.`;
    case 'flow': return `Enter when buys reach ${draft.threshold}% of Phoenix taker flow, with at least $1,000 filled over 20s.`;
    case 'momentum-flow': return `Enter when the midpoint gains 2 bps in 4s and buys reach ${draft.threshold}% of Phoenix taker flow, with at least $1,000 filled over 20s.`;
  }
}

export function describeLabRule(draft: LabDraft) {
  const base = describeBaseRule(draft);
  if (!draft.conditions?.length) return base;
  const conditions = draft.conditions.map(({ metric, lookbackMs, operator, threshold }) => {
    const { name, unit } = labMetrics[metric];
    const formatted = unit === 'USD' ? `$${threshold}` : `${threshold}${unit === '%' ? '%' : ' bps'}`;
    return `${name.toLowerCase()}${lookbackMs ? ` over ${lookbackMs / 1_000}s` : ''} is ${operator === 'gte' ? 'at least' : 'at most'} ${formatted}`;
  });
  return base + ' Also require that ' + conditions.join(' and ') + '.';
}
