import { isArenaMarket } from '@market-reps/arena-contract';
import type { ArenaInstrument, ArenaMarket } from '@market-reps/arena-contract';
import { crossVenueCoin, paperMarketBlocker } from '@market-reps/execution/phoenix/tape';
import type { PhoenixInstrumentConfig } from '@market-reps/execution/phoenix/tape';

export function phoenixCatalog(hasSharedReplay: (market: ArenaMarket) => Promise<boolean>) {
  let cached: { asOf: number; markets: ArenaInstrument[] } | undefined;
  let pending: Promise<NonNullable<typeof cached>> | undefined;
  let retryAt = 0;
  let localReplays: Promise<ArenaInstrument[]> | undefined;

  async function recordedInstruments() {
    const rows: ArenaInstrument[] = [];
    for (const [market, name, coinGeckoId] of [['SOL-PERP', 'Solana', 'solana'], ['BTC-PERP', 'Bitcoin', 'bitcoin']] as const) {
      if (await hasSharedReplay(market)) rows.push({ market, name, coinGeckoId, assetClass: 'crypto', aliases: [], sharedReplay: true, paperBlocker: null });
    }
    return rows;
  }

  async function refresh() {
    const response = await fetch('https://perp-api.phoenix.trade/v1/view/exchange', { redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error('Phoenix catalog returned HTTP ' + response.status);
    const snapshot = await response.json() as { markets: PhoenixInstrumentConfig[] };
    if (!Array.isArray(snapshot.markets) || !snapshot.markets.length) throw new Error('Empty Phoenix catalog.');
    const ids = new Set<string>();
    const markets: ArenaInstrument[] = [];
    for (const config of snapshot.markets) {
      const market = config.symbol + '-PERP';
      if (typeof config.symbol !== 'string' || !isArenaMarket(market) || ids.has(market)) throw new Error('Invalid Phoenix instrument identity.');
      ids.add(market);
      markets.push({ market, name: config.metadata?.name || config.symbol, aliases: config.metadata?.searchAliases ?? [],
        assetClass: config.metadata?.assetClass ?? 'other', coinGeckoId: crossVenueCoin(config),
        paperBlocker: paperMarketBlocker(config), sharedReplay: await hasSharedReplay(market) });
    }
    cached = { asOf: Date.now(), markets: markets.sort((a, b) => a.market.localeCompare(b.market)) };
    return cached;
  }

  return async () => {
    if (cached && Date.now() - cached.asOf < 300_000) return { ...cached, stale: false };
    if (Date.now() >= retryAt) {
      pending ??= refresh().catch(error => { retryAt = Date.now() + 10_000; throw error; }).finally(() => { pending = undefined; });
      try { return { ...await pending, stale: false }; } catch {}
    }
    const fallback = cached?.markets ?? await (localReplays ??= recordedInstruments());
    if (fallback.length) return { asOf: cached?.asOf ?? null, stale: true, markets: fallback.map(row => ({
      ...row, paperBlocker: row.paperBlocker ?? 'Recording requires a current Phoenix catalog. Retry to check availability.',
    })) };
    throw new Error('Phoenix market catalog is temporarily unavailable.');
  };
}
