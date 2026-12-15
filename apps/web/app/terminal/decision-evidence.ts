import type { PhoenixSignalGraph } from '@market-reps/execution/phoenix';
import type { PacketUpdate, TerminalSignalValues } from '@market-reps/arena-contract';
type Reading = {
  reference: string;
  action: string;
  momentumBps?: number;
  dispersionBps?: number;
  bidDepthSharePct?: number;
};
type Book = { slot: number; bids: [number, number][]; asks: [number, number][] };
type Order = {
  orderId: number | string;
  reference: string;
  leg?: string;
  side?: string;
  lots?: string;
  arrivalAt?: number;
  terms?: { requestedBaseLots: string; limitPriceQuoteLotsPerUnit?: string };
};
type Fill = {
  arrivalBook?: Book;
  orderId?: number;
  reference: string;
  at: number;
  leg: string;
  filledBaseLots: string;
  quoteLots: string;
  feeQuoteLots: string;
  slot?: number;
  reason?: string;
  positionBaseLots?: string;
  bookAgeMs?: number;
};
export type Result = {
  market: string;
  names: { reference: string; name: string }[];
  graph?: PhoenixSignalGraph;
  graphHash?: string;
  decimals?: number;
  packet: {
    at: number;
    sequence: number;
    previousPacket?: number;
    nextPacket?: number;
    previousOrder?: number;
    nextOrder?: number;
    kind: string;
    indexing?: boolean;
    updates: PacketUpdate[];
    orders: { orderId: string; stages: (PacketUpdate & { sequence: number })[] }[];
    previous?: number;
    next?: number;
    previousValues?: Record<string, boolean | number | null>;
    values?: Record<string, boolean | number | null>;
    book?: Book;
    decisions: Reading[];
    intents: Order[];
    accounts: Fill[];
  } | null;
};
export type Entry = {
  at: number;
  sequence: number;
  changes: {
    signalReadings?: TerminalSignalValues[];
    decisions: Reading[];
    intents: Order[];
    accounts: Fill[];
    funding?: unknown[];
  };
};
const reasons: Record<string, string> = {
  'below-momentum': 'Skipped · Momentum below threshold',
  'base-rule-missed': 'Skipped · Base rule failed',
  'rule-skip': 'Skipped · Entry filter failed',
  position: 'Skipped · Position already open',
  'order-pending': 'Skipped · Order pending',
  'window-limit': 'Skipped · Entry already attempted this window',
  'entry-cutoff': 'Skipped · Entry window closed',
  'submit-entry': 'Entry requested',
};
export function describe(d: Reading, p: NonNullable<Result['packet']>, amount: (s: string) => string) {
  const order = p.intents.find((o) => o.reference === d.reference && o.leg === 'entry');
  if (order) {
    if (!order.terms && !order.lots) return 'No executable entry price';
    const fill = p.accounts.find((f) => f.reference === d.reference && f.orderId === order.orderId);
    if (!fill) return 'Entry requested';
    if (Number(fill.filledBaseLots) === 0) return 'Unfilled · ' + (fill.reason ?? 'No matched size');
    return (
      (order.side === 'sell' ? 'Sold ' : 'Bought ') +
      amount(fill.filledBaseLots) +
      (Number(fill.filledBaseLots) < Number(order.terms?.requestedBaseLots ?? order.lots)
        ? ' · Partial fill'
        : '')
    );
  }
  return reasons[d.action] ?? d.action;
}

// Frozen runtimes that predate node capture still logged a few named observations.
// Match those inputs by operation. Never re-evaluate historical gates in the browser.
export function savedReadings(
  graph: PhoenixSignalGraph | undefined,
  changes: Entry['changes'],
): TerminalSignalValues | undefined {
  if (changes.signalReadings?.[0]) return changes.signalReadings[0];
  if (!graph || !changes.decisions.length) return;
  const saved: TerminalSignalValues = {};
  for (const n of graph.nodes) {
    const key =
      n.op === 'bid-depth-share-pct' && n.levels === 5
        ? 'bidDepthSharePct'
        : n.op === 'midpoint-return-bps' && n.lookbackMs === 4000
          ? 'momentumBps'
          : n.op === 'recorded-metric' && n.metric === 'cross_venue_price_dispersion_bps'
            ? 'dispersionBps'
            : null;
    if (!key) continue;
    const readings = new Set(
      changes.decisions
        .map((d) => d[key])
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v)),
    );
    if (readings.size === 1) saved[n.id] = [...readings][0];
  }
  return Object.keys(saved).length ? saved : undefined;
}
