import type { BookLevel } from './index.ts';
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

export type DecisionTrace = {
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
  events: {
    id: string;
    variant: number;
    window: number;
    outcome: 'skipped' | 'partial' | 'filled' | 'unfilled' | 'unpriced';
    reason: string;
    ruleHash: string;
    trace: DecisionTrace;
  }[];
};
