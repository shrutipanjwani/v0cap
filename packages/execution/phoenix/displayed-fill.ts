import { BPS_DENOMINATOR, QUOTE_LOTS_PER_USD, baseUnitsToBaseLotsWithMarketParams, usdToQuoteLots } from '@ellipsis-labs/rise';
import type { BookLevel, BookSnapshot, PhoenixMarketUnits } from './market.ts';

export const quoteUsd = (atoms: bigint) => Number(atoms) / Number(QUOTE_LOTS_PER_USD);
export const roundUp = (n: bigint, d: bigint) => (n + d - 1n) / d;

export function midpoint(book: BookSnapshot) {
  if (book.bids.length && book.asks.length) return (usdToQuoteLots(book.bids[0][0]) + usdToQuoteLots(book.asks[0][0])) / 2n;
}

export function cappedPrice(mid: bigint, capBps: number, tick: bigint, side: 'buy' | 'sell') {
  const direction = side === 'buy' ? 1n : -1n;
  const limit = mid * (BPS_DENOMINATOR + direction * BigInt(capBps));
  const denominator = tick * BPS_DENOMINATOR;
  return (side === 'buy' ? limit / denominator : roundUp(limit, denominator)) * tick;
}

export function visibleDepth(levels: BookLevel[], cap: bigint, tick: bigint, side: 'buy' | 'sell', rules: PhoenixMarketUnits) {
  const depth = new Map<bigint, bigint>();
  for (const [price, amount] of levels) {
    const quote = usdToQuoteLots(price);
    if (side === 'buy' ? quote > cap : quote < cap) break;
    if (quote % tick !== 0n) throw new Error('A replay price does not align with the saved Phoenix tick size.');
    depth.set(quote, baseUnitsToBaseLotsWithMarketParams(amount, rules));
  }
  return depth;
}

export function fillDisplayedDepth(depth: Map<bigint, bigint>, requested: bigint, scale: bigint, feeRate: bigint) {
  let remaining = requested;
  let turnover = 0n;
  for (const [price, available] of depth) {
    if (remaining === 0n) break;
    const used = remaining < available ? remaining : available;
    depth.set(price, available - used);
    remaining -= used;
    turnover += used * price / scale;
  }
  return { filled: requested - remaining, remaining, turnover, fee: roundUp(turnover * feeRate, QUOTE_LOTS_PER_USD) };
}

export function refreshDisplayedDepth(previous: Map<bigint, bigint>, current: Map<bigint, bigint>, available: Map<bigint, bigint>) {
  const result = new Map<bigint, bigint>();
  for (const [price, size] of current) {
    const updated = (available.get(price) ?? 0n) + size - (previous.get(price) ?? 0n);
    result.set(price, updated > 0n ? updated : 0n);
  }
  return result;
}
