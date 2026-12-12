export type ReplaySetup = {
  side: 'buy' | 'sell';
  notionalUsd: number;
  capBps: number;
  slices: number;
  intervalMs: number;
  latencyMs: number;
  maxBookAgeMs: number;
};

export type ExecutionStudyResult = {
  requestedBase: number;
  filledBase: number;
  exitedBase: number;
  peakLeftoverBase: number;
  windowsWithLeftover: number;
  blockedOrders: number;
  feesUsd: number;
  realizedNetUsd: number | null;
  markedNetUsd: number | null;
};

export type ExecutionStudy = {
  protocol: 'sol-paper-execution-comparison-v1';
  market: 'SOL-PERP';
  tapeId: string;
  commitment: string;
  notionalUsd: number;
  cutoffMs: number;
  capBps: number;
  holdMs: number;
  slices: number;
  intervalMs: number;
  variants: { reference: string; name: string; fingerprint: string; immediate: ExecutionStudyResult; sliced: ExecutionStudyResult;
    slicedExit: ExecutionStudyResult; windows: {
      startAt: number; signalAt: number | null; immediate?: ExecutionStudyResult; sliced?: ExecutionStudyResult; slicedExit?: ExecutionStudyResult;
    }[] }[];
};

export type ReplayMarketRules = {
  metadata?: { assetClass?: string | null; coinGeckoId?: string | null } | null;
  symbol: string;
  source: string;
  capturedAt: number;
  tickSize: number;
  baseLotsDecimals: number;
  takerFee: number;
};

export type MissingReplayBook = 'book-gap' | 'stale-book' | 'outside-tape';

export type ReplayOrder = {
  arrivalMs: number;
  requestedBase: number;
  filledBase: number;
  status: 'filled' | 'partial' | 'no-depth' | MissingReplayBook;
  notionalUsd: number;
  feeUsd: number;
  observedBook: { sequence: number; slot: number; slotIndex: number | null; offsetMs: number; ageMs: number } | null;
};

export type ReplayPolicy = {
  policy: 'immediate' | 'sliced';
  status: 'filled' | 'partial' | 'unfilled' | 'incomplete-evidence';
  filledBase: number;
  unfilledBase: number;
  fillPct: number;
  filledNotionalUsd: number;
  averagePriceUsd: number | null;
  feeUsd: number;
  executedShortfallUsd: number;
  unfilledOpportunityCostUsd: number | null;
  implementationShortfallUsd: number | null;
  blockedOrders: number;
  orders: ReplayOrder[];
};

export type ExecutionReplayReport = {
  model: 'capped-displayed-depth-v1';
  evidenceSha256: string;
  tapeStartedAt: number;
  tapeEndedMs: number;
  setup: ReplaySetup;
  effectiveMaxBookAgeMs: number;
  rules: ReplayMarketRules;
  decision: { offsetMs: number; sequence: number; slot: number; referencePriceUsd: number; limitPriceUsd: number; targetBase: number };
  horizon: { offsetMs: number; referencePriceUsd: number | null; unavailableReason: MissingReplayBook | 'one-sided-book' | null };
  results: ReplayPolicy[];
};
