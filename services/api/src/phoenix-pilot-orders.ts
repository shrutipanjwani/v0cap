import { baseLots, OrderFlags, quoteLots, SelfTradeBehavior, Side, ticks, usdToQuoteLots } from '@ellipsis-labs/rise';
import { pilotLimits, type PhoenixMakerRules, type MakerOrderIntent } from '@market-reps/execution/phoenix';

export function pilotMarketUnits(rules: PhoenixMakerRules) {
  if (!Number.isSafeInteger(rules.tickSize) || rules.tickSize <= 0 || !Number.isInteger(rules.baseLotsDecimals) ||
      rules.baseLotsDecimals < 0 || rules.baseLotsDecimals > 6) throw new Error('Unsupported Phoenix market units.');
  const scale = 10n ** BigInt(rules.baseLotsDecimals);
  return { scale, tick: BigInt(rules.tickSize) * scale };
}

export function pilotOrderPackets(intents: readonly MakerOrderIntent[], rules: PhoenixMakerRules, lastValidSlot: bigint) {
  const { scale, tick } = pilotMarketUnits(rules);
  const capUsd = pilotLimits.maxQuoteNotionalUsdc;
  if (tick <= 0n || lastValidSlot <= 0n || intents.length !== 2 || !intents.some(order => order.side === 'buy') ||
      !intents.some(order => order.side === 'sell') || new Set(intents.map(order => order.clientOrderId)).size !== 2) {
    throw new Error('Pilot requires a valid tick and expiry and exactly one bid and one ask with different quote IDs.');
  }
  return intents.map(intent => {
    const quantity = BigInt(intent.requestedBaseLots);
    const price = BigInt(intent.limitPriceQuoteLotsPerSol);
    if (quantity <= 0n || quantity > BigInt(pilotLimits.quoteBaseLots) || quantity > BigInt(pilotLimits.maxInventoryBaseLots) ||
        price <= 0n || price % tick !== 0n) {
      throw new Error('A Phoenix quote exceeds the approved size, price precision or notional cap.');
    }
    if (quantity * price > usdToQuoteLots(capUsd) * scale) {
      const notional = Number(quantity * price) / Number(scale) / 1_000_000;
      throw new Error(rules.symbol + ' quote costs $' + notional.toFixed(6) + ' and exceeds your $' + capUsd + ' cap.');
    }
    return { side: intent.side === 'buy' ? Side.Bid : Side.Ask, priceInTicks: ticks(price / tick), numBaseLots: baseLots(quantity),
      clientOrderId: BigInt(intent.clientOrderId), slide: false, cancelExisting: false, lastValidSlot, orderFlags: OrderFlags.None };
  });
}

export function pilotClosePacket(position: bigint, rules: PhoenixMakerRules, bid: number, ask: number, lastValidSlot: bigint, clientOrderId: bigint) {
  const { tick } = pilotMarketUnits(rules);
  if ((position !== 1n && position !== -1n) || tick <= 0n || lastValidSlot <= 0n || !Number.isFinite(bid) ||
      !Number.isFinite(ask) || bid <= 0 || ask <= bid) throw new Error('Close requires one ' + rules.symbol + '-PERP lot and a fresh two-sided book.');
  const buy = position < 0n;
  const price = usdToQuoteLots(buy ? ask : bid);
  if (price % tick !== 0n) throw new Error('Close price is off tick.');
  return { side: buy ? Side.Bid : Side.Ask, priceInTicks: ticks(price / tick), numBaseLots: baseLots(1n),
    numQuoteLots: null, minBaseLotsToFill: baseLots(1n), minQuoteLotsToFill: quoteLots(1n),
    selfTradeBehavior: SelfTradeBehavior.Abort, matchLimit: null, clientOrderId, lastValidSlot,
    orderFlags: OrderFlags.ReduceOnly, cancelExisting: false };
}

export function estimatedTradingFee(priceQuoteLotsPerUnit: string, rate: number, rules: PhoenixMakerRules) {
  if (!Number.isFinite(rate) || rate < 0 || rate >= 1) throw new Error('Unsupported Phoenix trading fee.');
  return Number(priceQuoteLotsPerUnit) / 1_000_000 / Number(pilotMarketUnits(rules).scale) * rate;
}
