import type { ArenaMarket, CrossVenuePerpContext } from '@market-reps/arena-contract';

const endpoint = 'https://pro-api.coingecko.com/api/v3/derivatives';
type Ticker = Record<string, unknown>;

function numeric(value: unknown) {
  return (typeof value === 'number' || (typeof value === 'string' && value.trim())) && Number.isFinite(Number(value)) ? Number(value) : null;
}

export async function capturePerpContext(signal: AbortSignal, key: string | undefined, market: ArenaMarket = 'SOL-PERP', coin: string | null = market === 'SOL-PERP' ? 'solana' : market === 'BTC-PERP' ? 'bitcoin' : null): Promise<CrossVenuePerpContext> {
  const tag = market === 'SOL-PERP' ? {} : { market };
  const missing = () => ({ status: 'unavailable', source: 'CoinGecko', receivedAt: Date.now(), ...tag }) as const;
  if (!key || !coin) return missing();
  try {
    const response = await fetch(endpoint + '?coin_ids=' + encodeURIComponent(coin) + '&contract_type=perpetual', { headers: { 'x-cg-pro-api-key': key }, redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]) });
    if (!response.ok) return missing();
    const ticks = await response.json() as Ticker[];
    const receivedAt = Date.now();
    if (!Array.isArray(ticks)) return missing();
    return selectPerpContext(ticks, receivedAt, market, coin);
  } catch { return missing(); }
}

export function selectPerpContext(ticks: Ticker[], receivedAt: number, market: ArenaMarket, coin: string):CrossVenuePerpContext {
  const tag = market === 'SOL-PERP' ? {} : { market };
  const latest = new Map<string, Extract<CrossVenuePerpContext, { status: 'available' }>['venues'][number]>();
  for (const ticker of ticks) {
    if (ticker?.coin_id !== coin || ticker.contract_type !== 'perpetual' || typeof ticker.exchange_id !== 'string' || typeof ticker.market !== 'string') continue;
    const seconds = numeric(ticker.last_traded_at);
    if (seconds === null || !Number.isSafeInteger(seconds) || seconds <= 0 || seconds * 1_000 > receivedAt || receivedAt - seconds * 1_000 > 3_600_000) continue;
    const exchange = ticker.market.trim();
    const openInterestUsd = numeric(ticker.open_interest);
    if (!exchange || openInterestUsd === null || openInterestUsd <= 0 || (latest.get(ticker.exchange_id)?.openInterestUsd ?? 0) >= openInterestUsd) continue;
    const price = numeric(ticker.price);
    latest.set(ticker.exchange_id, { exchange, price: price !== null && price > 0 ? price : null,
      indexPrice: numeric(ticker.index), fundingRate: numeric(ticker.funding_rate), basis: numeric(ticker.basis), openInterestUsd, lastTradeAt: seconds * 1_000 });
  }
  const venues = [...latest.values()].sort((a, b) => (b.openInterestUsd ?? 0) - (a.openInterestUsd ?? 0)).slice(0, 8);
  if (!venues.length) return {status:'unavailable', source:'CoinGecko', receivedAt, ...tag};
  return { status: 'available', source: 'CoinGecko', receivedAt, venues, ...tag };
}
