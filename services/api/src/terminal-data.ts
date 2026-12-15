import type { FastifyInstance } from 'fastify';
import {
  isArenaMarket,
  type ArenaInstrument,
  type ArenaMarket,
  type CrossVenuePerpContext,
  type TerminalTicker,
} from '@market-reps/arena-contract';
import { perpContextIntervalMs } from './continuous-feed.ts';
import { selectPerpContext } from './perp-context.ts';

const finite = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const statsInterval = 10_000;

// A single Phoenix snapshot populates the picker, regardless of how many
// markets are visible. Only the selected markets need depth subscriptions.
async function readStats(signal: AbortSignal) {
  const response = await fetch('https://perp-api.phoenix.trade/v1/markets/stats/latest', {
    signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    redirect: 'error',
    cache: 'no-store',
  });
  if (!response.ok) throw Error('Market statistics unavailable');
  const snapshot = (await response.json()) as { markets: Record<string, unknown>[] };
  const result = new Map<ArenaMarket, TerminalTicker>();
  for (const row of snapshot.markets) {
    const market = String(row.symbol) + '-PERP',
      mark = finite(row.mark_price),
      before = finite(row.prev_day_mark_price),
      at = Number(row.timestamp_ms);
    if (!isArenaMarket(market) || !mark || mark < 0 || !Number.isSafeInteger(at) || at <= 0) continue;
    result.set(market, {
      market,
      at,
      mark,
      oracle: finite(row.oracle_price),
      changePct: before && before > 0 ? (mark / before - 1) * 100 : null,
      volumeUsd: finite(row.day_volume_usd),
      openInterestBase: finite(row.open_interest),
      fundingRate: finite(row.current_funding_rate),
    });
  }
  if (!result.size) throw Error('No valid market statistics');
  return result;
}

export function terminalData(
  app: FastifyInstance,
  catalog: () => Promise<{ markets: ArenaInstrument[] }>,
  workerContext: (market: ArenaMarket) => CrossVenuePerpContext | undefined,
  reserve: () => boolean,
) {
  const stop = new AbortController();
  app.addHook('preClose', async () => stop.abort());
  let prices = new Map<ArenaMarket, TerminalTicker>(),
    statsDue = 0,
    loading: Promise<void> | undefined;
  function tickers() {
    if (Date.now() >= statsDue && !loading) {
      statsDue = Date.now() + statsInterval;
      loading = readStats(stop.signal)
        .then((rows) => {
          prices = rows;
        })
        .catch(() => {})
        .finally(() => {
          loading = undefined;
        });
    }
    return loading;
  }
  app.get('/api/terminal/tickers', async (_, reply) => {
    await tickers();
    reply.header('Cache-Control', 'no-store');
    return { tickers: Array.from(prices.values()).filter((t) => Date.now() - t.at < 60_000) };
  });
  // For markets without worker context, project one shared derivatives
  // snapshot by CoinGecko ID. Only server-catalogued crypto is eligible.
  let next = 0,
    refreshing = false;
  const contexts = new Map<ArenaMarket, CrossVenuePerpContext>();
  const interval = Math.max(120_000, perpContextIntervalMs);
  function worker(market: ArenaMarket) {
    const c = workerContext(market);
    return c?.status === 'available' && Date.now() - c.receivedAt < Math.max(interval * 2, 300_000)
      ? c
      : undefined;
  }
  async function refresh(markets: ArenaMarket[]) {
    void tickers();
    const key = process.env.COINGECKO_ANALYST_API_KEY || process.env.COINGECKO_PRO_API_KEY;
    if (!key || refreshing || Date.now() < next || !markets.some((m) => !worker(m))) return;
    refreshing = true;
    try {
      const { markets: catalogue } = await catalog();
      const coins = catalogue.filter((m) => m.coinGeckoId);
      if (!coins.some((m) => markets.includes(m.market) && !worker(m.market))) return;
      if (stop.signal.aborted || !reserve()) {
        next = Date.now() + 15_000;
        return;
      }
      next = Date.now() + interval;
      const response = await fetch(
        'https://pro-api.coingecko.com/api/v3/derivatives?contract_type=perpetual',
        {
          headers: { 'x-cg-pro-api-key': key },
          redirect: 'error',
          signal: AbortSignal.any([stop.signal, AbortSignal.timeout(8000)]),
        },
      );
      if (!response.ok) return;
      const rows = await response.json();
      const at = Date.now();
      if (!Array.isArray(rows)) return;
      const grouped = new Map<string, Record<string, unknown>[]>();
      for (const r of rows) {
        if (typeof r?.coin_id !== 'string') continue;
        if (!grouped.has(r.coin_id)) grouped.set(r.coin_id, []);
        grouped.get(r.coin_id)!.push(r);
      }
      for (const { market, coinGeckoId } of coins)
        contexts.set(market, selectPerpContext(grouped.get(coinGeckoId!) ?? [], at, market, coinGeckoId!));
    } catch {
      next = Math.max(next, Date.now() + 15_000);
    } finally {
      refreshing = false;
    }
  }
  return {
    refresh,
    snapshot(market: ArenaMarket, at: number) {
      const ticker = prices.get(market),
        context = worker(market) ?? contexts.get(market);
      return {
        ticker: ticker && ticker.at <= at && at - ticker.at < 60_000 ? ticker : undefined,
        context:
          context && context.receivedAt <= at && at - context.receivedAt < Math.max(interval * 2, 300_000)
            ? context
            : undefined,
      };
    },
  };
}
export type TerminalData = ReturnType<typeof terminalData>;
