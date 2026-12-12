import { writeFile } from 'node:fs/promises';
import { FundingOverviewSeriesSchema, FundingRateHistoryResponseSchema } from '@ellipsis-labs/rise';
import { reconcilePhoenixFundingPoint } from '@market-reps/execution/phoenix';

const protocol = 'phoenix-sol-hourly-funding-v1';
const phoenixApi = 'https://perp-api.phoenix.trade';
const hour = 3_600_000;
type FundingResponse = { url: string; body: string };
type FundingRecording = { protocol: typeof protocol; from: number; through: number; capturedAt: number;
  overview: FundingResponse; rates: FundingResponse };

function fundingUrls(from: number, through: number, symbol: string) {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(through) || from < 2 * hour || through <= from || through - from > 72 * hour) {
    throw new Error('Specify a positive Phoenix funding interval of up to 72 hours in UTC milliseconds.');
  }
  const market = encodeURIComponent(symbol);
  const params = 'startTime=' + (from - 2 * hour) + '&endTime=' + (through + 2 * hour);
  return {
    overview: phoenixApi + '/v1/funding/overview/' + market + '?' + params + '&perMarketLimit=100',
    rates: phoenixApi + '/v1/funding/' + market + '/rates?' + params + '&limit=100',
  };
}

export function parsePhoenixFunding(raw: string, baseLotsDecimals: number, symbol = 'SOL') {
  const input = JSON.parse(raw) as FundingRecording;
  if (input.protocol !== protocol || !Number.isSafeInteger(input.capturedAt) || input.capturedAt < input.through) {
    throw new Error('Unsupported Phoenix funding recording.');
  }
  const urls = fundingUrls(input.from, input.through, symbol);
  if (input.overview.url !== urls.overview || input.rates.url !== urls.rates) throw new Error('Funding history sources do not match the sealed interval.');
  const overview = FundingOverviewSeriesSchema.parse(JSON.parse(input.overview.body));
  const rates = FundingRateHistoryResponseSchema.parse(JSON.parse(input.rates.body));
  const publishedRates = new Map(rates.rates.map(row => [row.timestamp, row.fundingRatePercentage]));
  if (overview.symbol !== symbol || rates.symbol !== overview.symbol || rates.marketId !== overview.marketId || publishedRates.size !== rates.rates.length) {
    throw new Error('The two Phoenix funding histories do not identify the same Phoenix market.');
  }
  const points = [...overview.points].sort((left, right) => left.timestamp - right.timestamp);
  const events = points.map((point, index) => {
    const at = point.timestamp * 1_000;
    const hourIndex = Math.floor(at / hour);
    if (!Number.isSafeInteger(at) || at <= 0 || at > input.capturedAt ||
        (index && hourIndex !== Math.floor(points[index - 1].timestamp * 1_000 / hour) + 1)) {
      throw new Error('Phoenix funding history has a duplicate or missing settlement hour.');
    }
    const { fundingUsdPerUnit, ...funding } = reconcilePhoenixFundingPoint(point, publishedRates.get(point.timestamp), baseLotsDecimals);
    return { ...funding, fundingUsdPerSol: fundingUsdPerUnit };
  });
  if (events.length !== publishedRates.size || !events.length || events[0].at > input.from || events.at(-1)!.at <= input.through) {
    throw new Error('Phoenix funding history does not bracket the full accounting interval.');
  }
  return { from: input.from, through: input.through, events: events.filter(event => event.at >= input.from && event.at <= input.through) };
}

export async function fetchPhoenixFunding(from: number, through: number, symbol = 'SOL') {
  const urls = fundingUrls(from, through, symbol);
  async function read(url: string): Promise<FundingResponse> {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error('Phoenix funding request failed with HTTP ' + response.status + '.');
    return { url, body: await response.text() };
  }
  const [overview, rates] = await Promise.all([read(urls.overview), read(urls.rates)]);
  const recording: FundingRecording = { protocol, from, through, capturedAt: Date.now(), overview, rates };
  return JSON.stringify(recording) + '\n';
}

export async function capturePhoenixFunding(from: number, through: number, output: string) {
  await writeFile(output, await fetchPhoenixFunding(from, through), { flag: 'wx', mode: 0o600, flush: true });
}
