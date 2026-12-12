import { fillDisplayedDepth, refreshDisplayedDepth, visibleDepth } from './displayed-fill.ts';
import type { BookSnapshot, PhoenixMarketUnits } from './market.ts';

type Frame = BookSnapshot & { offsetMs: number };

export function replayCappedSlices<Book extends Frame>({ side, cap, quantity, decisionsAt, latencyMs, frames, bookAt, rules, tick, scale, feeRate }:
  { side: 'buy' | 'sell'; cap: bigint; quantity: bigint; decisionsAt: number[]; latencyMs: number;
    frames: Iterable<Book>; bookAt: (offset: number) => Book | undefined; rules: PhoenixMarketUnits; tick: bigint; scale: bigint; feeRate: bigint }) {
  if (!decisionsAt.length || quantity <= 0n) return [];
  const count = BigInt(decisionsAt.length);
  const divisor = quantity / count;
  const remainder = quantity % count;
  const cursor = frames[Symbol.iterator]();
  let frame = cursor.next();
  let published = new Map<bigint, bigint>();
  let available = new Map<bigint, bigint>();

  return decisionsAt.flatMap((decisionAt, index) => {
    const requested = divisor + (BigInt(index) < remainder ? 1n : 0n);
    if (!requested) return [];
    const arrivalAt = decisionAt + latencyMs;
    while (!frame.done && frame.value.offsetMs <= arrivalAt) {
      const observed = visibleDepth(side === 'buy' ? frame.value.asks : frame.value.bids, cap, tick, side, rules);
      available = refreshDisplayedDepth(published, observed, available);
      published = observed;
      frame = cursor.next();
    }
    const book = bookAt(arrivalAt);
    return [{ decisionAt, arrivalAt, requested, book, ...(book ? fillDisplayedDepth(available, requested, scale, feeRate) : {
      filled: 0n, remaining: requested, turnover: 0n, fee: 0n,
    }) }];
  });
}
