import { midpoint } from './displayed-fill.ts';
import type { BookSnapshot } from './market.ts';

export function midpointReturnBps(book: BookSnapshot, reference: BookSnapshot | undefined) {
  const mid = midpoint(book);
  const prior = reference && midpoint(reference);
  if (mid && prior) return (Number(mid) - Number(prior)) / Number(prior) * 10_000;
}

export function bidDepthSharePct(book: BookSnapshot) {
  const bids = book.bids.slice(0, 5).reduce((sum, [, size]) => sum + size, 0);
  const asks = book.asks.slice(0, 5).reduce((sum, [, size]) => sum + size, 0);
  return bids && asks ? bids / (bids + asks) * 100 : undefined;
}
