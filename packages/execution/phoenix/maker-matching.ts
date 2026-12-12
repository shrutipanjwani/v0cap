import { baseUnitsToBaseLotsWithMarketParams, usdToQuoteLots } from '@ellipsis-labs/rise';
import type { PhoenixMarketUnits, PhoenixPrint } from './market.ts';

const min = (a: bigint, b: bigint) => a < b ? a : b;
const max = (a: bigint, b: bigint) => a > b ? a : b;

export function makerPublicPrint(trade: PhoenixPrint, rules: PhoenixMarketUnits, tick: bigint, includeUncross = false) {
  if (!['PlaceMarketOrder', 'PlaceLimitOrder'].includes(trade.instruction) && !(includeUncross && trade.instruction === 'UncrossCrank')) return;
  const lots = baseUnitsToBaseLotsWithMarketParams(Math.abs(trade.takerBase), rules);
  if (lots <= 0n) return;
  const priceNumerator = usdToQuoteLots(Math.abs(trade.takerQuote)) * 10n ** BigInt(rules.baseLotsDecimals);
  if (priceNumerator % (lots * tick) !== 0n) return;
  return { lots, price: priceNumerator / lots, side: trade.takerBase > 0 ? 'sell' as const : 'buy' as const };
}

export function makerQueueFill(lots: bigint, ahead: bigint, capacity: bigint, through: boolean) {
  const available = through ? lots : max(0n, lots - ahead);
  return { filled: min(capacity, available), ahead: through ? 0n : max(0n, ahead - lots) };
}
