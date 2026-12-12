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
