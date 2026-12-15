import { usdToQuoteLots } from '@ellipsis-labs/rise';
import { crossVenueBasisMetric } from '../../arena-contract/lab-metrics.ts';
import type { LabMetricQuery } from '../../arena-contract/lab-metrics.ts';
import type { CrossVenuePerpContext, PerpFlowEvidence } from '../../arena-contract/strategy-replay.ts';
import type { BookSnapshot, PhoenixMarketUnits } from './market.ts';
import { cappedPrice, midpoint, visibleDepth } from './displayed-fill.ts';
import { bidDepthSharePct } from './directional-signals.ts';

export type MetricInputs = {
  at: number;
  prior: (lookbackMs: number) => BookSnapshot | undefined;
  entryDepth: () => number | undefined;
  basis?: () => { mark: number; index: number } | undefined;
  flow?: (lookbackMs: number) => PerpFlowEvidence | undefined;
  context?: CrossVenuePerpContext;
};

function observedMid(book: BookSnapshot | undefined) {
  const mid = book && midpoint(book);
  return mid === undefined || mid <= 0n ? undefined : Number(mid);
}

export function entryDepthPercent(spec: { notionalUsd: number; capBps: number }, book: BookSnapshot, rules: PhoenixMarketUnits) {
  const mid = midpoint(book);
  const target = usdToQuoteLots(spec.notionalUsd);
  if (!mid || target <= 0n) return;
  const scale = 10n ** BigInt(rules.baseLotsDecimals);
  const tick = BigInt(rules.tickSize) * scale;
  const cap = cappedPrice(mid, spec.capBps, tick, 'buy');
  let notional = 0n;
  for (const [price, volume] of visibleDepth(book.asks, cap, tick, 'buy', rules)) notional += price * volume / scale;
  return Number(notional) / Number(target) * 100;
}

function freshVenuePrices(context: CrossVenuePerpContext | undefined, at: number, freshness: number) {
  if (context?.status !== 'available' || !Number.isSafeInteger(context.receivedAt) ||
      context.receivedAt > at || at - context.receivedAt > freshness) return null;
  const venues = context.venues.filter(v => v.exchange && v.price !== null && Number.isFinite(v.price) && v.price > 0 &&
    Number.isSafeInteger(v.lastTradeAt) && v.lastTradeAt <= context.receivedAt && at - v.lastTradeAt <= freshness);
  if (venues.length !== 8 || new Set(venues.map(v => v.exchange)).size !== 8) return null;
  return venues.map(v => v.price!).sort((a, b) => a - b);
}

export function contractPriceDispersion(context: CrossVenuePerpContext | undefined, at: number) {
  const prices=freshVenuePrices(context,at,15*60_000);
  if (!prices) return null;
  return (prices[7] - prices[0]) / ((prices[3] + prices[4]) / 2) * 10_000;
}

export function medianVenuePremium(context: CrossVenuePerpContext | undefined, at: number) {
  if (context?.status !== 'available' || context.receivedAt > at || at - context.receivedAt > 900_000) return;
  const premiums = new Map<string, number>();
  for (const {exchange, price, indexPrice, lastTradeAt} of context.venues) {
    if (exchange && price && price > 0 && indexPrice && indexPrice > 0 && Number.isFinite(price / indexPrice) &&
        lastTradeAt <= context.receivedAt && at - lastTradeAt <= 900_000)
      premiums.set(exchange, (price / indexPrice - 1) * 10_000);
  }
  const values = [...premiums.values()].sort((a, b) => a - b);
  if (values.length < 3) return;
  return (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2;
}

function crossVenueBasis(context: CrossVenuePerpContext | undefined, at: number) {
  const maxAgeMs = 900_000;
  if (context?.status !== 'available' || context.receivedAt > at || at - context.receivedAt > maxAgeMs) return;
  const venues = new Map<string, number>();
  for (const venue of context.venues) {
    if (venue.lastTradeAt <= context.receivedAt && at - venue.lastTradeAt <= maxAgeMs &&
      venue.basis !== null && Number.isFinite(venue.basis)) venues.set(venue.exchange, venue.basis);
  }
  if (venues.size < 3) return;
  const values = [...venues.values()];
  return (Math.max(...values) - Math.min(...values)) * 100;
}

function realizedVolatility(book: BookSnapshot, lookbackMs: number, prior: MetricInputs['prior']) {
  let previous = observedMid(prior(lookbackMs));
  if (!previous) return;
  let variance = 0;
  for (let ago = lookbackMs - 1_000; ago >= 0; ago -= 1_000) {
    const current = observedMid(ago === 0 ? book : prior(ago));
    if (!current) return;
    variance += Math.log(current / previous) ** 2;
    previous = current;
  }
  return Math.sqrt(variance) * 10_000;
}

export function phoenixMetric(book: BookSnapshot, query: LabMetricQuery, inputs: MetricInputs): number | undefined {
  const bid = book.bids[0]?.[0];
  const ask = book.asks[0]?.[0];
  switch (query.metric) {
    case 'relative_perp_premium_bps': {
      const global = medianVenuePremium(inputs.context, inputs.at);
      const local = inputs.basis?.();
      if (global === undefined || !local) return;
      return global - (local.mark / local.index - 1) * 10_000;
    }
    case 'phoenix_discount_to_venue_median_bps': {
      const prices=freshVenuePrices(inputs.context,inputs.at,60_000);
      if (!prices || !bid || !ask || bid>=ask) return;
      const median=(prices[3]+prices[4])/2;
      return (median-(bid+ask)/2)/median*10_000;
    }
    case 'cross_venue_price_dispersion_bps': return contractPriceDispersion(inputs.context, inputs.at) ?? undefined;
    case crossVenueBasisMetric: return crossVenueBasis(inputs.context, inputs.at);
    case 'realized_volatility_bps': return realizedVolatility(book, query.lookbackMs ?? 20_000, inputs.prior);
    case 'mark_to_index_basis_bps': {
      const pair = inputs.basis?.();
      return pair && (pair.mark - pair.index) / pair.index * 10_000;
    }
    case 'spread_bps': return bid && ask ? (ask - bid) / ((bid + ask) / 2) * 10_000 : undefined;
    case 'mid_return_bps': {
      const current = observedMid(book);
      const prior = observedMid(inputs.prior(query.lookbackMs ?? 4_000));
      return current && prior ? (current - prior) / prior * 10_000 : undefined;
    }
    case 'bid_depth_share_pct': return bidDepthSharePct(book);
    case 'entry_depth_to_target_pct': return inputs.entryDepth();
    case 'taker_buy_share_pct':
    case 'taker_volume_usd': {
      const flow = inputs.flow?.(query.lookbackMs ?? 20_000);
      if (flow?.status !== 'usable') return;
      if (query.metric === 'taker_volume_usd') return flow.volumeUsd ?? undefined;
      if (flow.volumeUsd && flow.buyShare !== null) return flow.buyShare * 100;
      return undefined;
    }
  }
}
