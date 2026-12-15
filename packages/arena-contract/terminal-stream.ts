import type { TerminalQuote, CrossVenuePerpContext } from './index.ts';
import type { ArenaMarket } from './strategy-lab.ts';

// Sequence is contiguous only within one market and stream. Packet is the
// durable worker cursor, which can skip non-book events and other markets.
export const terminalProtocol = 'v0cap.terminal.v1';
export type TerminalSignalValues = Record<string, number | boolean | null>;
export type TerminalTicker = {
  market: ArenaMarket;
  at: number;
  mark: number;
  oracle: number | null;
  changePct: number | null;
  volumeUsd: number | null;
  openInterestBase: number | null;
  fundingRate: number | null;
};
export type TerminalTrade = { at: number; price: number; size: number; side: 'buy' | 'sell' };
export type TerminalSnapshot = {
  ticker?: TerminalTicker;
  context?: CrossVenuePerpContext;
  trades?: TerminalTrade[];
  tradeFeed?: 'connected' | 'waiting' | 'interrupted';
};
export type TerminalFrame<Graph> = {
  protocol: typeof terminalProtocol;
  stream: string;
  market: ArenaMarket;
  sequence: number;
  packet: number | null;
  at: number;
} & (
  | (TerminalSnapshot & {
      kind: 'book';
      quote: TerminalQuote & {
        slotIndex: number | null;
        transport: 'ws' | 'http';
        exchangeAt: number | null;
      };
      signal: { hash: string; graph: Graph; values: TerminalSignalValues };
    })
  | {
      kind: 'gap';
      reason: 'source-change' | 'feed-gap' | 'invalid-book' | 'stale' | 'cursor-regressed';
    }
);

export type PacketUpdate = {
  at: number;
  action: string;
  reference?: string;
  orderId?: string | number;
  [field: string]: unknown;
};
