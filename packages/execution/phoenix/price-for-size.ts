import { usdToQuoteLots } from '@ellipsis-labs/rise';
import { visibleDepth } from './displayed-fill.ts';
import type { BookSnapshot, PhoenixMarketUnits } from './market.ts';
import type { OrderSide } from '../strategy.ts';

export function priceForSize(book: BookSnapshot | undefined, side: OrderSide, quantity: bigint, rules: PhoenixMarketUnits, limit?: bigint) {
  if (quantity <= 0n) throw new Error('Target size must be positive.');
  if (!book?.asks.length || !book.bids.length || book.bids[0][0] >= book.asks[0][0]) return null;
  const levels = side === 'buy' ? book.asks : book.bids;
  const tick = BigInt(rules.tickSize) * 10n ** BigInt(rules.baseLotsDecimals);
  const depth = visibleDepth(levels, limit ?? usdToQuoteLots(levels[levels.length - 1][0]), tick, side, rules);
  let filled = 0n;
  let weighted = 0n;
  for (const [price, lots] of depth) {
    const remaining = quantity - filled;
    const used = lots < remaining ? lots : remaining;
    weighted += price * used;
    filled += used;
    if (filled === quantity) break;
  }
  return { coveredLots: String(filled), vwapUsd: filled === quantity ? Number(weighted) / Number(filled) / 1e6 : null };
}
