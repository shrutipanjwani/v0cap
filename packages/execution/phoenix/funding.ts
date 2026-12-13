import { setTimeout as delay } from 'node:timers/promises';
import { FundingOverviewSeriesSchema, FundingRateHistoryResponseSchema, QUOTE_LOTS_PER_USD } from '@ellipsis-labs/rise';
import type { PhoenixMakerRules } from './market.ts';

const precision = 1_000_000_000_000n;
const rateTolerance = precision / 1_000_000n;
const abs = (value: bigint) => value < 0n ? -value : value;

function fixedDecimal(input: string) {
  const parts = /^(-?)(\d+)(?:\.(\d{1,12}))?$/.exec(input);
  if (!parts) throw new Error('Unsupported Phoenix funding decimal.');
  const value = BigInt(parts[2]) * precision + BigInt((parts[3] ?? '').padEnd(12, '0'));
  return parts[1] ? -value : value;
}

export function reconcilePhoenixFundingPoint(point: { timestamp: number; fundingAmountPerUnit: string; markPrice: string },
  publishedRate: string | undefined, baseLotsDecimals: number) {
  const at = point.timestamp * 1_000;
  const amount = fixedDecimal(point.fundingAmountPerUnit);
  const mark = fixedDecimal(point.markPrice);
  const denominator = precision * 10n ** BigInt(baseLotsDecimals);
  const quoteLots = amount * QUOTE_LOTS_PER_USD;
  if (!Number.isSafeInteger(at) || at <= 0 || publishedRate === undefined || mark <= 0n || quoteLots % denominator !== 0n ||
      abs(amount * 100n * precision - fixedDecimal(publishedRate) * mark) > mark * rateTolerance) {
    throw new Error('Phoenix funding amount, rate, and mark price do not reconcile at ' + at + '.');
  }
  return { at, fundingQuoteLotsPerBaseLot: quoteLots / denominator, fundingUsdPerUnit: point.fundingAmountPerUnit,
    hourlyRatePercent: publishedRate, markPriceUsd: point.markPrice };
}

export async function readPublishedFunding(rules: PhoenixMakerRules, from: number, through: number, stop: AbortSignal) {
  const market = encodeURIComponent(rules.symbol);
  const base = 'https://perp-api.phoenix.trade/v1/funding';
  const query = new URLSearchParams({ startTime: String(from), endTime: String(through) }).toString();
  async function read(path: string): Promise<unknown> {
    const request = () => fetch(base + path, { signal: AbortSignal.any([stop, AbortSignal.timeout(5_000)]), redirect: 'error' });
    let response = await request();
    const retrySeconds = Number(response.headers.get('retry-after'));
    if (response.status === 429 && retrySeconds > 0 && retrySeconds <= 10) {
      await response.body?.cancel();
      await delay(Math.ceil(retrySeconds * 1000), undefined, { signal: stop });
      response = await request();
    }
    if (!response.ok) throw new Error('Phoenix funding returned HTTP ' + response.status + '.');
    return response.json();
  }
  const [overviewRaw, ratesRaw] = await Promise.all([
    read('/overview/' + market + '?' + query + '&perMarketLimit=10'),
    read('/' + market + '/rates?' + query + '&limit=10'),
  ]);
  const overview = FundingOverviewSeriesSchema.parse(overviewRaw);
  const rates = FundingRateHistoryResponseSchema.parse(ratesRaw);
  if (overview.symbol !== rules.symbol || rates.symbol !== rules.symbol || rates.marketId !== overview.marketId) {
    throw new Error('Phoenix funding returned inconsistent market identifiers.');
  }
  const publishedRates = new Map(rates.rates.map(row => [row.timestamp, row.fundingRatePercentage]));
  const confirmed = overview.points.filter(point => point.timestamp * 1_000 <= through)
    .sort((left, right) => left.timestamp - right.timestamp);
  if (!confirmed.length || new Set(confirmed.map(point => point.timestamp)).size !== confirmed.length ||
      publishedRates.size !== rates.rates.length) throw new Error('Phoenix funding has missing or repeated observations.');
  return confirmed.map(point => reconcilePhoenixFundingPoint(point, publishedRates.get(point.timestamp), rules.baseLotsDecimals));
}
