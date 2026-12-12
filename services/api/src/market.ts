import type { BookLevel, MarketBar, Observation } from '@market-reps/arena-contract';
import { isBookSide } from '@market-reps/execution/phoenix';

const pool = '3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv';
const spotPath = `networks/solana/pools/${pool}/ohlcv/minute?aggregate=1&limit=30&currency=usd&token=base`;
const bookUrl = 'https://perp-api.phoenix.trade/v1/view/orderbook/SOL';
const candlesUrl = 'https://perp-api.phoenix.trade/v1/candles/SOL?timeframe=1m&limit=30';
const poolPage = `https://www.geckoterminal.com/solana/pools/${pool}`;

type RawBook = { slot: number; mid: number; symbol: string; asks: BookLevel[]; bids: BookLevel[] };
type RawSpot = { data: { attributes: { ohlcv_list: number[][] } } };

async function requestJson<T>(url: string, source: string, headers: Record<string, string> = {}) {
  const response = await fetch(url, {
    headers: { accept: 'application/json', ...headers },
    redirect: 'error',
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error(`${source} returned HTTP ${response.status}.`);
  const data = await response.json() as T;
  return { data, receivedAt: Date.now() };
}

function spotProvider(): [name: string, url: string, headers: Record<string, string>] {
  const analyst = process.env.COINGECKO_ANALYST_API_KEY;
  const pro = process.env.COINGECKO_PRO_API_KEY;
  const demo = process.env.COINGECKO_DEMO_API_KEY;
  if (analyst) return ['CoinGecko Analyst', `https://pro-api.coingecko.com/api/v3/onchain/${spotPath}`, { 'x-cg-pro-api-key': analyst }];
  if (pro) return ['CoinGecko Pro', `https://pro-api.coingecko.com/api/v3/onchain/${spotPath}`, { 'x-cg-pro-api-key': pro }];
  if (demo) return ['CoinGecko Demo', `https://api.coingecko.com/api/v3/onchain/${spotPath}`, { 'x-cg-demo-api-key': demo }];
  return ['GeckoTerminal by CoinGecko', `https://api.geckoterminal.com/api/v2/${spotPath}`, {}];
}

const positive = (value: number) => Number.isFinite(value) && value > 0;

function closedSeries(bars: MarketBar[], capturedAt: number) {
  return bars.filter(bar => bar && Number.isSafeInteger(bar.time) && bar.time > 0 && bar.time + 60_000 <= capturedAt && positive(bar.close))
    .sort((left, right) => left.time - right.time).slice(-30);
}

export function prepareObservation(snapshot: Omit<Observation, 'id'>): Observation {
  const { capturedAt, book, perp, spot } = snapshot;
  const perpBars = closedSeries(perp.bars, capturedAt);
  const spotBars = closedSeries(spot.bars, capturedAt);
  if (!Number.isSafeInteger(capturedAt) || !Number.isSafeInteger(book.slot) || book.slot <= 0 || !positive(book.mid) ||
      !isBookSide(book.asks) || !book.asks.length ||
      (book.bids !== undefined && (!isBookSide(book.bids) || !book.bids.length)) ||
      perpBars.length < 2 || spotBars.length < 2) {
    throw new Error('The market snapshot was incomplete.');
  }
  const asks = [...book.asks].sort(([left], [right]) => left - right);
  const bids = book.bids?.slice().sort(([left], [right]) => right - left);
  if (bids && bids[0][0] > asks[0][0]) throw new Error('The Phoenix book is crossed.');
  return {
    id: `${book.slot}-${capturedAt}`,
    capturedAt,
    book: { ...book, asks, ...(bids ? { bids } : {}) },
    perp: { ...perp, bars: perpBars },
    spot: { ...spot, bars: spotBars },
  };
}

export async function observeMarket(): Promise<Observation> {
  const [spotName, spotUrl, spotHeaders] = spotProvider();
  const [book, candles, spot] = await Promise.all([
    requestJson<RawBook>(bookUrl, 'Phoenix book'),
    requestJson<MarketBar[]>(candlesUrl, 'Phoenix candles'),
    requestJson<RawSpot>(spotUrl, spotName, spotHeaders),
  ]);
  const received = [book.receivedAt, candles.receivedAt, spot.receivedAt];
  const capturedAt = Math.min(...received);
  if (Math.max(...received) - capturedAt > 5_000) throw new Error('The market observations arrived too far apart.');
  const { symbol, slot, mid, asks, bids } = book.data;
  if (symbol !== 'SOL') throw new Error('Phoenix returned a different market.');
  if (bids === undefined) throw new Error('Phoenix returned no bid depth.');
  return prepareObservation({
    capturedAt,
    book: { slot, mid, asks, bids, source: bookUrl, receivedAt: book.receivedAt },
    perp: { bars: candles.data.map(({ time, close }) => ({ time, close })), source: candlesUrl, receivedAt: candles.receivedAt },
    spot: {
      bars: spot.data.data.attributes.ohlcv_list.map(([time, , , , close]) => ({ time: time * 1_000, close })),
      source: poolPage, name: spotName, endpoint: spotUrl, receivedAt: spot.receivedAt,
    },
  });
}
