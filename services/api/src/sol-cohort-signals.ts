import type { CrossVenuePerpContext } from '@market-reps/arena-contract';
import { bidDepthSharePct } from '@market-reps/execution/phoenix';
import type { BookSnapshot } from '@market-reps/execution/phoenix';

export const minute = 60_000;
export const hour = 60 * minute;
export const solCohortVersion = 'sol-cohort-v1';
export const solCohortNames = [
  'v0-phoenix-momentum', 'v0-breakout-taker-flow', 'v0-book-imbalance', 'v0-funding-carry',
  'v1-cg-dispersion-guard', 'v1-cg-oi-confirmed-breakout', 'v1-cg-funding-divergence',
  'v2-post-only-maker-slicer', 'v2-spread-vol-circuit-breaker', 'v2-conservative-no-trade-baseline',
] as const;
export type SolCohortRule = typeof solCohortNames[number];
export type Bar = { at: number; high: number; close: number };
export const breakoutPairPreset = 'sol-breakout-dispersion-v1';
export const breakoutPair = ['v0-phoenix-momentum','v1-cg-dispersion-guard'] as const;
export const pairTitles = ['SOL breakout','SOL breakout + CoinGecko price dispersion'] as const;
type Context = Extract<CrossVenuePerpContext, {status:'available'}>;

export function eightVenueReading(context: CrossVenuePerpContext | undefined, previous: Context | undefined, at: number) {
  if (context?.status !== 'available' || at < context.receivedAt || at - context.receivedAt > 15 * minute) return;
  const venues = context.venues.filter(v => v.price !== null && Number.isFinite(v.price) && v.price > 0 &&
    v.lastTradeAt <= context.receivedAt && at - v.lastTradeAt <= 15 * minute);
  if (venues.length !== 8 || new Set(venues.map(v => v.exchange)).size !== 8) return;
  const prices = venues.map(v => v.price!).sort((a,b) => a-b);
  const median = (prices[3] + prices[4]) / 2;
  const rates = venues.map(v => v.fundingRate).filter((r): r is number => r !== null && Number.isFinite(r)).sort((a,b) => a-b);
  let oiGrowthPct: number | undefined;
  if (previous && context.receivedAt - previous.receivedAt >= 10 * minute && context.receivedAt - previous.receivedAt <= 20 * minute) {
    let now = 0, then = 0;
    for (const v of venues) {
      const old = previous.venues.find(p => p.exchange === v.exchange && p.lastTradeAt <= previous.receivedAt &&
        previous.receivedAt - p.lastTradeAt <= 15 * minute);
      if (!old?.openInterestUsd || !v.openInterestUsd || !old.price || v.lastTradeAt <= old.lastTradeAt) { then = 0; break; }
      now += v.openInterestUsd / v.price!;
      then += old.openInterestUsd / old.price;
    }
    if (then > 0) oiGrowthPct = (now / then - 1) * 100;
  }
  return { dispersionBps: (prices[7] - prices[0]) / median * 10_000, oiGrowthPct,
    medianFundingPct: rates.length === 8 ? (rates[3] + rates[4]) / 2 : undefined,
    receivedAt: context.receivedAt };
}

type Inputs = { at: number; book: BookSnapshot; mid: number; bars: Bar[]; fundingBps?: number; buyShare?: number;
  cg: ReturnType<typeof eightVenueReading> };
type Decision = { side?: 'buy' | 'sell'; reason: string };
export function solCohortDecision(name: SolCohortRule, input: Inputs): Decision {
  const { mid, bars, book, at, cg, fundingBps } = input;
  const skip = (reason: string) => ({ reason });
  const buy = (reason: string) => ({side: 'buy' as const, reason});
  if (name === 'v2-conservative-no-trade-baseline') return skip('Cash benchmark');
  if (name === 'v2-post-only-maker-slicer') return buy('Post-only slice');
  if (name === 'v0-book-imbalance') return (bidDepthSharePct(book) ?? 0) >= 65 ? buy('L5 bid depth at least 65%') : skip('L5 bid depth below 65%');
  if (name === 'v0-funding-carry' || name === 'v1-cg-funding-divergence') {
    if (fundingBps === undefined) return skip('Awaiting observed Phoenix hourly funding');
    if (name === 'v1-cg-funding-divergence' && (cg?.medianFundingPct === undefined || Math.abs(cg.medianFundingPct) > 0.01))
      return skip(cg?.medianFundingPct === undefined ? 'Awaiting eight fresh funding observations' : 'Global funding outside neutral band');
    return Math.abs(fundingBps) >= 1 ? {side: fundingBps > 0 ? 'sell' : 'buy', reason:'Oppose the last settled hourly funding rate'} : skip('Phoenix funding below 1 bp');
  }
  const last = bars.slice(-15);
  if (last.length < 15 || last[0].at !== Math.floor(at/minute)*minute - 15*minute) return skip('Warming 15-minute breakout');
  if (mid <= Math.max(...last.map(b => b.high))) return skip('Below prior 15-minute high');
  if (name === 'v0-breakout-taker-flow' && (input.buyShare === undefined || input.buyShare < 0.6))
    return skip(input.buyShare === undefined ? 'Awaiting Phoenix taker flow' : 'Taker buy share below 60%');
  if (name === 'v1-cg-dispersion-guard') {
    if (!cg) return skip('Awaiting eight fresh CoinGecko contract prices');
    if (cg.dispersionBps > 12) return skip('Price dispersion above 12 bps');
  }
  if (name === 'v1-cg-oi-confirmed-breakout') {
    if (cg?.oiGrowthPct === undefined || input.buyShare === undefined) return skip('Awaiting matched OI samples and Phoenix taker flow');
    if (cg.oiGrowthPct < 0.5 || input.buyShare < 0.6) return skip('OI growth below 0.5% or taker buy share below 60%');
  }
  if (name === 'v2-spread-vol-circuit-breaker') {
    if ((book.asks[0][0]-book.bids[0][0])/mid*10_000 > 3) return skip('Spread above 3 bps');
    if (bars.length < 31) return skip('Warming adjacent volatility windows');
    const closes = bars.slice(-31).map(b => b.close);
    const squared = closes.slice(1).map((v,i) => Math.log(v/closes[i])**2);
    const variance = (xs: number[]) => xs.reduce((s,v) => s+v,0);
    if (variance(squared.slice(15)) > 9*variance(squared.slice(0,15))) return skip('15-minute volatility above 3x');
  }
  return buy('Above prior 15-minute high');
}
