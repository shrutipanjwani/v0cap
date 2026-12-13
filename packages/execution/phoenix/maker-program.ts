import { decideMakerOrders, type MakerOrderIntent } from './maker-orders.ts';
import type { MakerEvent } from './maker-runtime.ts';
import { makerPolicy } from './maker-policy.ts';
import { makerQuoter } from './quoter.ts';
import type { PhoenixMakerRules } from './market.ts';

export type MakerTerms = PhoenixMakerRules & { marketPubkey: string; quoteUsd: number; inventoryUsd: number };
export type MakerDecision = {
  at: number; positionLots: string; reason: string; withdraw: string | null; intents: MakerOrderIntent[];
};
export type MakerDecisionFn = (event: MakerEvent, position: bigint) => MakerDecision;

export function startMakerProgram(terms: MakerTerms, namespace: string): MakerDecisionFn {
  const tick = BigInt(terms.tickSize) * 10n ** BigInt(terms.baseLotsDecimals);
  const strategy = makerQuoter(tick, BigInt(makerPolicy.quoteBaseLots), BigInt(makerPolicy.maxInventoryBaseLots), terms);
  let bookAt = -Infinity;
  let feedAt = -Infinity;
  let lastQuote = -Infinity;
  let clock = 0;
  let outstanding = false;
  let ended = false;
  return (event, position) => {
    const { at, kind } = event;
    if (ended || !Number.isSafeInteger(at) || at <= 0 || at < clock) throw new Error('Invalid maker event clock.');
    clock = at;
    const decision: MakerDecision = { at, positionLots: String(position), reason: kind, withdraw: null, intents: [] };
    const cancel = (reason: string) => {
      if (outstanding) decision.withdraw = reason;
      outstanding = false;
    };
    if (kind === 'book-gap' || kind === 'fill-gap' || kind === 'end') {
      if (kind === 'book-gap') bookAt = -Infinity;
      if (kind === 'fill-gap') feedAt = -Infinity;
      ended = kind === 'end';
      cancel(ended ? 'end-of-tape' : kind);
      return decision;
    }
    if (at - bookAt > makerPolicy.bookMaxAgeMs || at - feedAt > makerPolicy.feedMaxIdleMs) cancel('stale-market-data');
    if (kind === 'ready' || ((kind === 'pulse' || kind === 'fills') && Number.isFinite(feedAt))) feedAt = at;
    if (kind !== 'book') return decision;
    const { book } = event;
    bookAt = at;
    if (!book.bids.length || !book.asks.length || book.bids[0][0] >= book.asks[0][0]) {
      bookAt = -Infinity;
      decision.reason = 'one-sided-or-locked-book';
      cancel(decision.reason);
    } else if (at - feedAt > makerPolicy.feedMaxIdleMs) {
      decision.reason = 'stale-market-data';
      cancel(decision.reason);
    } else if (at - lastQuote < makerPolicy.refreshMs) {
      decision.reason = 'refresh-window';
    } else {
      decision.intents = decideMakerOrders(strategy, { position }, book, namespace, at);
      decision.reason = decision.intents.length ? 'quote' : 'no-capacity';
      cancel(decision.reason === 'quote' ? 'replace' : decision.reason);
      lastQuote = at;
      outstanding = decision.intents.length > 0;
    }
    return decision;
  };
}
