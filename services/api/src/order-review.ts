import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  baseUnitsToBaseLotsWithMarketParams, BPS_DENOMINATOR, buildMarketOrderPacketFromMarketParams,
  createPhoenixClient, feeRateToMicro, QUOTE_LOTS_PER_USD, SelfTradeBehavior, Side, usdToQuoteLots,
} from '@ellipsis-labs/rise';
import type { Observation, OrderReview, OrderReviewRequest } from '@market-reps/arena-contract';
import { phoenixRulesSnapshot } from '@market-reps/execution/phoenix/tape';
import { compare } from './decision.ts';

const symbol = 'SOL';
const phoenixUrl = 'https://perp-api.phoenix.trade';
export const phoenix = createPhoenixClient({ apiUrl: phoenixUrl, ws: false, exchangeMetadata: { stream: false } });

type MarketRules = {
  symbol: string;
  marketStatus: string;
  marketPubkey: string;
  tickSize: number;
  baseLotsDecimals: number;
  takerFee: number;
  isolatedOnly: boolean;
  capturedAt: number;
};

const recordedRules: MarketRules = JSON.parse(await readFile(phoenixRulesSnapshot, 'utf8'));
const liveMaxAge = 30_000;

export class OrderReviewError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 409) {
    super(message);
    this.statusCode = statusCode;
  }
}

const exactDecimal = (atoms: bigint, decimals: number) => {
  const digits = atoms.toString().padStart(decimals + 1, '0');
  if (decimals === 0) return digits;
  return `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`.replace(/\.?0+$/, '');
};

export async function reviewOrder(observation: Observation, input: OrderReviewRequest, recorded: boolean) {
  if (!recorded && Date.now() >= observation.capturedAt + liveMaxAge) {
    throw new OrderReviewError('This book is out of date. Load a live snapshot and compare again.');
  }
  if (compare(observation, input.setup)[input.variant] !== 'eligible') {
    throw new OrderReviewError('This setup is waiting. Change the setup or load a new market observation.');
  }

  const rules = recorded ? recordedRules : { ...await phoenix.api.exchange().getMarket(symbol), capturedAt: Date.now() };
  if (rules.symbol !== symbol || rules.marketStatus !== 'active' || rules.isolatedOnly) {
    throw new OrderReviewError('Phoenix SOL-PERP is unavailable for this cross-margin order.');
  }
  if (!Number.isSafeInteger(rules.tickSize) || rules.tickSize <= 0 || !Number.isSafeInteger(rules.baseLotsDecimals) ||
      rules.baseLotsDecimals < 0 || rules.baseLotsDecimals > 6 || !Number.isFinite(rules.takerFee) || rules.takerFee < 0) {
    throw new OrderReviewError('The venue returned unsupported market precision or fees.', 503);
  }

  const tickSize = BigInt(rules.tickSize);
  const scale = 10n ** BigInt(rules.baseLotsDecimals);
  const denominator = BPS_DENOMINATOR * QUOTE_LOTS_PER_USD;
  const capQuoteLots = usdToQuoteLots(observation.book.mid) * (denominator + usdToQuoteLots(input.setup.capBps)) / denominator;
  const capTicks = capQuoteLots / (tickSize * scale);
  if (capTicks <= 0n) throw new OrderReviewError('The price cap is smaller than one Phoenix tick.');

  const quoteLotsPerBaseLot = capTicks * tickSize;
  const amountLots = usdToQuoteLots(input.setup.notional) / quoteLotsPerBaseLot;
  if (amountLots <= 0n) throw new OrderReviewError('The target notional is smaller than one Phoenix lot at the price cap.');

  const roundedCap = quoteLotsPerBaseLot * scale;
  const availableLots = observation.book.asks.reduce((total, [price, size]) => usdToQuoteLots(price) <= roundedCap
    ? total + baseUnitsToBaseLotsWithMarketParams(size, rules) : total, 0n);
  if (availableLots < amountLots) {
    throw new OrderReviewError('The book is too thin at the exact Phoenix tick. Increase the price cap or reduce the size, then compare again.');
  }

  const maxNotional = amountLots * quoteLotsPerBaseLot;
  const feeRate = BigInt(feeRateToMicro(rules.takerFee));
  const base: Omit<OrderReview, 'id'> = {
    source: recorded ? 'recorded' : 'live', symbol: 'SOL-PERP', side: 'buy', bookSlot: observation.book.slot,
    bookCapturedAt: observation.capturedAt, rulesCapturedAt: rules.capturedAt,
    sizeSol: exactDecimal(amountLots, rules.baseLotsDecimals), sizeBaseLots: amountLots.toString(),
    minimumFillSol: exactDecimal(1n, rules.baseLotsDecimals), capUsdc: exactDecimal(roundedCap, 6), capTicks: capTicks.toString(),
    maxNotionalUsdc: exactDecimal(maxNotional, 6),
    estimatedTakerFeeUsdc: exactDecimal((maxNotional * feeRate + QUOTE_LOTS_PER_USD - 1n) / QUOTE_LOTS_PER_USD, 6),
    expiresAt: recorded ? null : observation.capturedAt + liveMaxAge,
  };
  const id = createHash('sha256').update(JSON.stringify([
    observation.id, input.variant, input.setup.notional, input.setup.capBps, input.setup.confirmationBps, rules.marketPubkey,
    base.sizeBaseLots, base.minimumFillSol, base.capTicks, base.estimatedTakerFeeUsdc, base.maxNotionalUsdc,
  ])).digest('hex');
  const packet = buildMarketOrderPacketFromMarketParams({
    side: Side.Bid, baseUnits: base.sizeSol, priceLimitUsd: base.capUsdc, minBaseUnitsToFill: base.minimumFillSol,
    selfTradeBehavior: SelfTradeBehavior.Abort, lastValidSlot: recorded ? null : BigInt(observation.book.slot) + 75n,
  }, rules);
  if (packet.priceInTicks !== capTicks || packet.numBaseLots !== amountLots || packet.minBaseLotsToFill !== 1n) {
    throw new OrderReviewError('Phoenix rounded the order differently. No transaction was prepared.', 503);
  }
  return { review: { ...base, id }, packet, market: rules.marketPubkey };
}
