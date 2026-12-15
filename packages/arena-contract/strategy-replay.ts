export type StrategySpec = {
  version: 1;
  momentumWindowMs: number;
  momentumBps: number;
  flowWindowMs: number;
  minPoolUsd: number;
  minBuyShare: number;
  holdMs: number;
  notionalUsd: number;
  capBps: number;
  latencyMs: number;
};

export type StrategyRun = {
  variant: 'momentum' | 'momentum-spot-flow' | 'momentum-perp-flow';
  commitment: string;
  result: 'waiting' | 'filtered' | 'unfilled' | 'incomplete' | 'closed';
  reason: string;
  entry: StrategyFill | null;
  exit: StrategyFill | null;
  positionSol: number;
  netPnlUsd: number | null;
};

export type PerpStrategySpec = Omit<StrategySpec, 'minPoolUsd'> & { minPerpUsd: number };

export type PerpCohortCandidate = {
  name: string;
  confirmation: { kind: 'momentum' } | { kind: 'perp-flow'; minUsd: number; minBuyShare: number };
};

export type PerpCohortSummary = {
  protocol: 'cohort-sol-perp-v1';
  cohortCommitment: string;
  comparableTrials: number;
  triggeredTrials: number;
  standings: { candidate: PerpCohortCandidate; netPnlUsd: number | null; closedTrades: number; stayedFlat: number }[];
  qualification: 'insufficient-evidence';
};

export type PerpCohortReport = PerpCohortSummary & {
  trials: {
    startAt: number;
    endAt: number;
    comparable: boolean;
    results: { name: string; result: StrategyRun['result']; netPnlUsd: number | null; reason: string }[];
  }[];
};

export type PerpFlowEvidence = {
  status: 'usable' | 'unavailable' | 'window-uncovered';
  source?: 'phoenix-websocket';
  keptAfterFailedRefresh?: true;
  receivedAt: number | null;
  tradeCount: number | null;
  volumeUsd: number | null;
  buyShare: number | null;
};

export type CrossVenuePerpContext = { status: 'available'; source: 'CoinGecko'; receivedAt: number; venues: {
  exchange: string; price: number | null; indexPrice?: number | null; fundingRate: number | null; basis: number | null; openInterestUsd: number | null; lastTradeAt: number;
}[] } | { status: 'unavailable'; source: 'CoinGecko'; receivedAt: number };

export type StrategyFill = { decisionAt: number; arrivalAt: number; slot: number; bookAgeMs: number; requestedSol: number; filledSol: number; notionalUsd: number; feeUsd: number; limitUsd: number };
export type SpotFlowEvidence = {
  pool: string;
  receivedAt: number | null;
  lastTradeAt: number | null;
  status: 'usable' | 'unavailable' | 'stale-trades' | 'window-uncovered' | 'verification-incomplete';
  tradeCount: number | null;
  buyShare: number | null;
  volumeUsd: number | null;
};

export type StrategyReplayReport = {
  protocol: 'paired-sol-trial-v1';
  spec: StrategySpec;
  evidenceSha256: string;
  market: 'SOL-PERP';
  durationMs: number;
  bookCount: number;
  spotPollCount: number;
  opportunity: { at: number; momentumBps: number; spot: SpotFlowEvidence[] } | null;
  qualification: 'insufficient-evidence';
  runs: StrategyRun[];
};

export type ForwardTrialReport = {
  protocol: 'paired-sol-forward-v1';
  market: 'SOL-PERP';
  evidenceSha256: string;
  ruleCommitment: string;
  lockedBeforeCapture: boolean;
  startedAt: number;
  windowMs: number;
  phoenix: { websocketBooks: number; snapshotBooks: number; p95GapMs: number | null; intervalsOver1s: number };
  spot: { received: number; verified: number; availableBeforeStreamEnd: number };
  qualification: 'insufficient-evidence';
  trials: {
    startAt: number; endAt: number; outcome: 'no-signal' | 'insufficient-evidence' | 'comparable';
    opportunity: StrategyReplayReport['opportunity']; runs: StrategyRun[];
  }[];
  comparison: { comparableTrials: number; momentumPnlUsd: number | null; spotFlowPnlUsd: number | null };
};

export type ForwardTrialSummary = Pick<ForwardTrialReport, 'protocol' | 'market' | 'evidenceSha256' | 'lockedBeforeCapture' | 'startedAt' | 'windowMs' | 'phoenix' | 'spot' | 'qualification' | 'comparison'> & {
  trials: {
    startAt: number; endAt: number; outcome: ForwardTrialReport['trials'][number]['outcome'];
    spotStatuses: SpotFlowEvidence['status'][];
    runs: Pick<StrategyRun, 'variant' | 'result' | 'netPnlUsd' | 'reason'>[];
  }[];
};

export type PerpForwardReport = Pick<ForwardTrialReport, 'market' | 'evidenceSha256' | 'ruleCommitment' | 'lockedBeforeCapture' | 'startedAt' | 'windowMs' | 'phoenix' | 'qualification'> & {
  protocol: 'paired-sol-perp-v1';
  spec: PerpStrategySpec;
  context: CrossVenuePerpContext;
  flow: { successfulPolls: number; unavailablePolls: number; recoveredTriggers?: number; liveRecoveredTriggers?: number };
  trials: {
    startAt: number; endAt: number; outcome: ForwardTrialReport['trials'][number]['outcome'];
    opportunity: { at: number; momentumBps: number; flow: PerpFlowEvidence } | null; runs: StrategyRun[];
  }[];
  comparison: { comparableTrials: number; momentumPnlUsd: number | null; perpFlowPnlUsd: number | null };
};

export type PerpForwardSummary = Omit<PerpForwardReport, 'trials' | 'spec' | 'ruleCommitment'> & {
  trials: (Omit<PerpForwardReport['trials'][number], 'runs'> & { runs: Pick<StrategyRun, 'variant' | 'result' | 'netPnlUsd' | 'reason'>[] })[];
  cohort?: PerpCohortSummary;
};
