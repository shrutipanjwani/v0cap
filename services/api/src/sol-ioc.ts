import { buildPlaceMarketOrderIx, baseLots, OrderFlags, quoteLots, SelfTradeBehavior, Side, ticks } from '@ellipsis-labs/rise';
import type { SolOrder, SolProgram } from '@market-reps/execution/phoenix/sol-program';

type Venue = {
  symbol: string; tickSize: number; baseLotsDecimals: number; position: bigint; slot: bigint; now: number
};

export function checkSolIocFreshness(order: SolOrder, venue: Pick<Venue, 'now' | 'slot'>) {
  const ageMs = venue.now - order.decisionAt;
  const slotDelta = venue.slot - BigInt(order.slot);
  if (!Number.isSafeInteger(ageMs) || ageMs < 0 || ageMs >= 1000 || slotDelta < 0n || slotDelta > 4n)
    throw new Error(`Phoenix IOC outside its freshness window (age ${ageMs} ms, slot delta ${slotDelta}).`);
}

export function solIocMarketPacket(order: SolOrder, program: SolProgram, venue: Omit<Venue, 'position'>) {
  checkSolIocFreshness(order, venue);
  const buy = order.leg === 'entry';
  if (program.market !== 'SOL-PERP' || order.market !== program.market || venue.symbol !== 'SOL' ||
      program.tickSize !== venue.tickSize || program.baseLotsDecimals !== venue.baseLotsDecimals ||
      (order.leg !== 'entry' && order.leg !== 'exit') || order.requestedBaseLots !== '1')
    throw new Error('Phoenix market, account or order size disagrees with the frozen strategy.');
  const scale = 10n ** BigInt(program.baseLotsDecimals);
  const tick = BigInt(program.tickSize) * scale;
  const price = BigInt(order.limitPriceQuoteLotsPerUnit);
  if (price <= 0n || price % tick !== 0n || (buy && price > BigInt(program.maxEntryQuoteLots) * scale))
    throw new Error('Phoenix IOC price exceeds the frozen terms.');
  return unsignedSolIoc(order, venue);
}

export function unsignedSolIoc(order: SolOrder, venue: Pick<Venue, 'now' | 'slot' | 'symbol' | 'tickSize' | 'baseLotsDecimals'>) {
  checkSolIocFreshness(order,venue);
  if (venue.symbol !== 'SOL' || order.market !== 'SOL-PERP' || !['entry','exit'].includes(order.leg))
    throw Error('Expected a SOL-PERP directional IOC.');
  const price = BigInt(order.limitPriceQuoteLotsPerUnit);
  const tick = BigInt(venue.tickSize) * 10n ** BigInt(venue.baseLotsDecimals);
  const quantity = BigInt(order.requestedBaseLots);
  if (quantity <= 0n || price <= 0n || tick <= 0n || price % tick !== 0n) throw Error('Invalid Phoenix IOC terms.');
  const buy = order.leg === 'entry';
  return { side: buy ? Side.Bid : Side.Ask, priceInTicks: ticks(price / tick), numBaseLots: baseLots(quantity),
    numQuoteLots: null, minBaseLotsToFill: baseLots(1n), minQuoteLotsToFill: quoteLots(0n), selfTradeBehavior: SelfTradeBehavior.Abort,
    matchLimit: null, clientOrderId: BigInt(order.clientOrderId), lastValidSlot: BigInt(order.slot) + 5n,
    orderFlags: buy ? OrderFlags.None : OrderFlags.ReduceOnly, cancelExisting: false };
}

export function solIocPacket(order: SolOrder, program: SolProgram, venue: Venue) {
  if (venue.position !== (order.leg === 'entry' ? 0n : 1n))
    throw new Error('Phoenix account position disagrees with the frozen strategy.');
  return solIocMarketPacket(order, program, venue);
}

type Accounts = Omit<Parameters<typeof buildPlaceMarketOrderIx>[0], 'orderPacket'>;

export function solIocInstruction(order: SolOrder, program: SolProgram, venue: Venue, accounts: {
  trader: string; traderAccount: string; orderbook: string; splineCollection: string; perpAssetMap: string;
  globalTraderIndex: readonly string[]; activeTraderBuffer: readonly string[];
  programAddress: string; globalConfigurationAddress: string; logAuthorityAddress: string;
}) {
  return buildPlaceMarketOrderIx({ ...accounts as Accounts, orderPacket: solIocPacket(order, program, venue) });
}
