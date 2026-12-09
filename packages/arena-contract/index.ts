export type MarketBar = { time: number; close: number };

export type Observation = {
  id: string;
  capturedAt: number;
  book: { slot: number; mid: number; source: string; receivedAt: number; asks: [number, number][] };
  perp: { bars: MarketBar[]; source: string };
  spot: { bars: MarketBar[]; name: string; source: string; endpoint: string };
};

export type Setup = { notional: number; capBps: number; confirmationBps: number };
export type ComparisonRequest = { observationId: string; setup: Setup };
export type Verdict = 'eligible' | 'depth' | 'spot' | 'stale';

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
