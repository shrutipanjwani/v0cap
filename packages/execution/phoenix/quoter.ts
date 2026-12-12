import { usdToQuoteLots } from '@ellipsis-labs/rise';
import type { MarketStrategy, OrderIntent } from '../strategy.ts';
import { midpoint } from './displayed-fill.ts';
import { makerPolicy } from './maker-policy.ts';
import type { BookSnapshot } from './market.ts';

const sides = ['buy', 'sell'] as const;
const min = (a: bigint, b: bigint) => a < b ? a : b;
const max = (a: bigint, b: bigint) => a > b ? a : b;
const maximum = BigInt(makerPolicy.maxInventoryBaseLots);
const size = BigInt(makerPolicy.quoteBaseLots);
export function makerQuoter(tick: bigint, quoteSize = size, maxPosition = maximum,
  budget?: { quoteUsd: number; inventoryUsd: number; baseLotsDecimals: number }): MarketStrategy<BookSnapshot, bigint, OrderIntent[]> {
  const quoteBudget = budget ? usdToQuoteLots(budget.quoteUsd) * 10n ** BigInt(budget.baseLotsDecimals) : undefined;
  const inventoryBudget = budget ? usdToQuoteLots(budget.inventoryUsd) * 10n ** BigInt(budget.baseLotsDecimals) : undefined;
  return { decide(book, position) {
    const mid = midpoint(book);
    if (!mid || book.bids[0][0] >= book.asks[0][0]) return [];
    const center = (mid / tick - position * BigInt(makerPolicy.maxInventorySkewTicks) / maxPosition) * tick;
    const edge = BigInt(makerPolicy.halfSpreadTicks) * tick;
    const bid = min(center - edge, usdToQuoteLots(book.bids[0][0]));
    const ask = max(center + edge, usdToQuoteLots(book.asks[0][0]));
    return sides.flatMap(side => {
      const price = side === 'buy' ? bid : ask;
      if (price <= 0n) return [];
      const maximum = inventoryBudget === undefined ? maxPosition : min(maxPosition, inventoryBudget / price);
      const capacity = side === 'buy' ? maximum - position : maximum + position;
      const sizeAtPrice = quoteBudget === undefined ? quoteSize : min(quoteSize, quoteBudget / price);
      const baseLots = min(sizeAtPrice, capacity);
      return baseLots > 0n ? [{ side, policy: 'post-only', baseLots, limitPriceQuoteLotsPerSol: price }] : [];
    });
  } };
}
