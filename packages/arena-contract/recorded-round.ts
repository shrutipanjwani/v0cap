import type { BookLevel } from './index.ts';
import type { LabDecision, ThesisVariant } from './strategy-lab.ts';
import type { CrossVenuePerpContext, StrategyFill } from './strategy-replay.ts';

export type SignalReading = {
  name: string;
  unit: 'bps' | '%' | 'USD';
  source: string;
  observed: number;
  operator: 'gte' | 'lte';
  threshold: number;
  passed: boolean;
};

export type DecisionBook = {
  receivedAt: number;
  slot: number;
  sequence: number;
  asks: BookLevel[];
  bids: BookLevel[];
};

type BreakoutRange = { from: number; until: number; highUsd: number | null; midpointUsd: number | null };

export type DecisionTrace = {
  range?: BreakoutRange;
  at: number;
  book: DecisionBook;
  signals: SignalReading[];
  order?: {
    side: 'buy' | 'sell';
    fill: StrategyFill;
    book: DecisionBook;
    consumed: BookLevel[];
  };
};

export type UnpricedDecisionOrder = {
  side: 'buy' | 'sell';
  stage: 'pricing' | 'arrival';
  at: number;
  reason: 'outside-tape' | 'book-gap' | 'stale-book' | 'no-book' | 'missing-midpoint';
  requestedBase: number;
  limitUsd: number | null;
  lastBook?: { frame: DecisionBook; ageMs: number };
};

export type PairedDecision = {
  windowStartAt: number;
  at: number | null;
  book: DecisionBook | null;
  bookMaxAgeMs?: number;
  capBps?: number;
  sides: [PairedSide, PairedSide];
};

export type PairedSide = {
  variant: ThesisVariant;
  decision: LabDecision;
  signals: SignalReading[];
  signalPass: boolean | null;
  orders: NonNullable<DecisionTrace['order']>[];
  decisionSignal?: { at: number; readings: SignalReading[]; range?: BreakoutRange };
  unpricedOrders?: UnpricedDecisionOrder[];
};

export function decisionsDiverge(left: LabDecision, right: LabDecision) {
  return left.result !== right.result || left.entry?.decisionAt !== right.entry?.decisionAt ||
    left.entry?.filledSol !== right.entry?.filledSol || left.exit?.filledSol !== right.exit?.filledSol;
}

export type RecordedRound = {
  instrument: { symbol: string; venue: string; base: string; quote: string };
  tapeId: string;
  rulesHash: string;
  startedAt: number;
  endedAt: number;
  comparableWindows: number;
  totalWindows: number;
  notionalUsd: number;
  bookMaxAgeMs: number;
  context: CrossVenuePerpContext;
  variants: { name: string; netPnlUsd: number | null; drawdownUsd: number | null; fills: number; closed: number; cumulativeUsd: number[] }[];
  comparisons: PairedDecision[];
};

export type SignalTrace = {
  protocol: 'phoenix-decision-trace-v1';
  market: string;
  tapeId: string;
  commitment: string;
  ledgerId: string;
  ruleFingerprint: string;
  reference: string;
  graphHash: string;
  baseSymbol: string;
  baseLotsPerUnit: string;
  quoteLotsPerUsd: string;
  rules: { name: string; unit: SignalReading['unit']; operator: SignalReading['operator']; threshold: number }[];
  books: Record<number, DecisionBook>;
  frames: {
    sequence: number;
    receivedAt: number;
    kind: string;
    bookSequence: number | null;
    sampledAt: number | null;
    range?: BreakoutRange;
    before: (number | null)[];
    after: (number | null)[];
    passed: boolean | null;
    action: string | null;
    intent: { orderId: number; decisionAt: number; arrivalAt: number; terms?: { requestedBaseLots: string; limitPriceQuoteLotsPerUnit: string } } | null;
  }[];
  scheduledExits: { orderId: number; decisionAt: number; arrivalAt: number }[];
};
