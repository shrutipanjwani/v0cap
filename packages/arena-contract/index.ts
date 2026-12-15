export type { ArenaTemplate, ArenaDecision } from './discovery.ts';
export type { ExecutionReplayReport, MissingReplayBook, ReplayMarketRules, ReplayOrder, ReplayPolicy, ReplaySetup } from './execution-replay.ts';
export { describeLabRule, labRulePayload, labSignals, labVariantRef, remainingLabExposure, starterLabKinds, summarizeLabExecution } from './strategy-lab.ts';
export { crossVenueBasisMetric, labMetricCatalogVersion, labMetrics } from './lab-metrics.ts';
export type { LabCondition, LabMetricId, LabMetricQuery } from './lab-metrics.ts';
export { decisionsDiverge } from './recorded-round.ts';
export type { ExecutionStudy, ExecutionStudyResult } from './execution-replay.ts';
export type { DecisionBook, DecisionTrace, SignalTrace, PairedDecision, PairedSide, RecordedRound, SignalReading, UnpricedDecisionOrder } from './recorded-round.ts';
export { researchStarters, marketResearchStarters } from './research-starters.ts';
export type { CapitalReadiness, DevnetSettlementLeg, DevnetSettlementReceipt, LabDecision, LabDraft, LabKind, LabReport, PrivacyRingsStatus, PrivateRounds, ReadinessCheck, Thesis, ThesisVariant, ThesisTrial } from './strategy-lab.ts';
export type { FundedOrder, FundedRound, FundedRoundVariant, FundedRoundWindow, PaperRunLedger } from './strategy-lab.ts';
export type { PaperCampaign, PaperCampaignLock, PaperCampaignReview } from './strategy-lab.ts';
export type { SelectedSkip, SkipSelection } from './strategy-lab.ts';
export type { DevnetReleaseReview, DevnetReleaseTerms, PhoenixDevnetDestination } from './strategy-lab.ts';
export type { CrossVenuePerpContext, ForwardTrialReport, ForwardTrialSummary, PerpCohortCandidate, PerpCohortReport, PerpCohortSummary, PerpFlowEvidence, PerpForwardReport, PerpForwardSummary, PerpStrategySpec, SpotFlowEvidence, StrategyFill, StrategyReplayReport, StrategyRun, StrategySpec } from './strategy-replay.ts';

export type AgentCredit = { id: string; name: string; host: string; trader: string };
export const agentHosts = ['Claude', 'ChatGPT', 'Grok', 'Muse', 'Hermes', 'Codex', 'Other'] as const;
export type ArenaExperiment = {role:'Control'|'Variant'|'Benchmark'|'Independent';controlId:string|null; allocation:number;startedAt:number;
  markedAt:number|null;netUsd:number|null;windows?:number;tradedWindows?:number;cash:boolean};
export type ArenaSolMarket = {
  pollIntervalMs:number; relativePremiumBps:number|null;
  book:{at:number;mid:number;bid:number;ask:number;bidSharePct:number|null}|null;
  context:{at:number;venues:{exchange:string;price:number|null;indexPrice?:number|null;fundingRate:number|null;openInterestUsd:number|null;basis:number|null;lastTradeAt:number}[]}|null;
  lastAttemptAt:number|null; contextAvailable:boolean; history:{at:number;mid:number}[];
};
export type ArenaFillMark={at:number;sequence:number;kind:'Entry fill'|'Exit fill'|'Funding';netUsd:number|null;feeUsd?:number;turnoverUsd?:number;paymentUsd?:number};
export type ArenaEventReceipt={book?:{slot:number;bids:[number,number][];asks:[number,number][]};at:number;sequence:number;label:string;market:string;events:ArenaFillMark[];
  decision?:{action:string;observedBps?:number;limitBps:number;slot?:number;snapshotAgeMs?:number|null;fresh?:boolean}};
export type ArenaFork = {label:string;market:import('./strategy-lab.ts').ArenaMarket} & (
  {kind:'rule';draft:import('./strategy-lab.ts').LabDraft;execution:{capBps:number;holdMs:number;latencyMs:number};runtimeSha256?:string} |
  {kind:'btc';preset:import('./btc-experiment.ts').BtcPreset;value:number;runtimeSha256:string}
);
export type ArenaVisibility = 'unlisted' | 'private' | 'public';
export type ArenaSimulation = { privateScore?: {returnPct:number|null; hasFill:boolean; ageMs:number|null}; fork?:ArenaFork; startingCapitalUsd?:number;tradeCashUsd?:number;positionValueUsd?:number|null;markedNetUsd?:number|null;markAt?:number;endedAt?:number;fundingUsd?:number;
  drawdownPct?:number|null;sharpe?:number|null;events?:ArenaFillMark[]; equityHistory?:{at:number;netUsd:number|null}[]; equity?:{at:number;netUsd:number|null}[]; fills?:number; feesUsd?:number; position?:number; paperSizeUsd?:number; startedAt?:number; pair?:{experiment_id:string;hypothesis_title:string}; experiment?: ArenaExperiment; agent?: AgentCredit; observedAt?: number; id: string; label: string; market: string; mode: 'Replay' | 'Forward' | 'Continuous'; cohort: string;
  status: string; curve: number[]; pnl: number | null; trades: number; drawdown: number | null; funding: boolean; eligible: boolean };
export type MarketBar = { time: number; close: number };
export type BookLevel = [price: number, quantity: number];

export type TerminalQuote = { at: number; slot: number; bid: number; ask: number; bids: BookLevel[]; asks: BookLevel[] };

export type Observation = {
  id: string;
  capturedAt: number;
  book: { slot: number; mid: number; source: string; receivedAt: number; asks: BookLevel[]; bids?: BookLevel[] };
  perp: { bars: MarketBar[]; source: string; receivedAt?: number };
  spot: { bars: MarketBar[]; name: string; source: string; endpoint: string; receivedAt?: number };
};

export type Setup = { notional: number; capBps: number; confirmationBps: number };
export type ComparisonRequest = { observationId: string; setup: Setup };
export type Verdict = 'eligible' | 'depth' | 'spot' | 'stale';
export type OrderVariant = 'baseline' | 'challenger';
export type OrderReviewRequest = ComparisonRequest & { variant: OrderVariant };
export type OrderSimulationRequest = OrderReviewRequest & { reviewId: string; authority: string };

export type OrderReview = {
  id: string;
  source: 'recorded' | 'live';
  symbol: 'SOL-PERP';
  side: 'buy';
  bookSlot: number;
  bookCapturedAt: number;
  rulesCapturedAt: number;
  sizeSol: string;
  sizeBaseLots: string;
  minimumFillSol: string;
  capUsdc: string;
  capTicks: string;
  maxNotionalUsdc: string;
  estimatedTakerFeeUsdc: string;
  expiresAt: number | null;
};

export type OrderSimulation = {
  authority: string;
  signerPublicKey: string;
  transaction: string;
  networkFeeLamports: string;
  simulationSlot: string;
};

export type Decision = {
  limitPrice: number;
  requested: number;
  quantity: number;
  averagePrice: number | null;
  levelCount: number;
  spotBps: number;
  baseline: Verdict;
  challenger: Verdict;
};

export type ComparisonResult = Decision & { evidenceId: string; evaluator: 'sol-entry-v1' };

export { isArenaMarket, marketBase } from './strategy-lab.ts';
export type { ArenaInstrument, ArenaMarket } from './strategy-lab.ts';

export * from './dispersion-experiment.ts';
export { libraryStrategies, officialStrategies, type OfficialStrategy, type CatalogScore } from './official-strategies.ts';
export { btcSettings, parseBtcExperiment, type BtcPreset, type BtcExperiment } from './btc-experiment.ts';

export {ageMs,capital,net,negativeEquity,hasFill,paperReturn} from './arena-score.ts';
export { terminalProtocol, type PacketUpdate, type TerminalFrame, type TerminalSignalValues, type TerminalTicker, type TerminalTrade, type TerminalSnapshot } from './terminal-stream.ts';
