'use client';

import { useEffect, useState } from 'react';
import { marketBase, type ArenaInstrument } from '@market-reps/arena-contract';
import { requestArena } from './arena-api';

type Catalog = { stale: boolean; markets: ArenaInstrument[] };

const groups = [
  { key: 'crypto', title: 'Crypto perps', description: 'Digital assets, from majors to long-tail tokens.', examples: ['SOL', 'BTC', 'ETH'] },
  { key: 'equities', title: 'Equity perps', description: 'Single stocks and exchange-traded funds.', examples: ['NVDA', 'TSLA', 'SPY'] },
  { key: 'commodities', title: 'Commodity perps', description: 'Metals and energy markets.', examples: ['GOLD', 'SILVER', 'WTIOIL'] },
  { key: 'fx', title: 'FX perps', description: 'Exchange rates between currencies.', examples: ['EURUSD', 'GBPUSD', 'USDJPY'] },
  { key: 'other', title: 'Other perps', description: 'Additional perpetual markets listed on Phoenix.', examples: [] },
];

const currencies = new Set(Intl.supportedValuesOf('currency'));

function groupKey({ assetClass, market }: ArenaInstrument) {
  const symbol = marketBase(market);
  if (assetClass === 'other' && symbol.length === 6 && currencies.has(symbol.slice(0, 3)) && currencies.has(symbol.slice(3))) return 'fx';
  return groups.some(({ key }) => key === assetClass) ? assetClass : 'other';
}

export default function LandingMarkets({ recordedMarket }: { recordedMarket: string }) {
  const [catalog, setCatalog] = useState<Catalog>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let refresh: number;
    async function load() {
      try {
        const result = await requestArena<Catalog>('/api/phoenix/markets', { signal: controller.signal });
        if (!controller.signal.aborted) {
          setCatalog(result);
          setFailed(false);
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        if (!controller.signal.aborted) refresh = window.setTimeout(load, 300_000);
      }
    }
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(refresh);
    };
  }, [attempt]);

  const unavailable = failed || catalog?.stale;
  const eligible = unavailable ? [] : (catalog?.markets ?? []).filter((m) => m.paperBlocker === null);
  return (
    <section className="landing-markets" id="markets" aria-labelledby="markets-heading">
      <header>
        <h2 id="markets-heading">What your AI can trade</h2>
        <p className="market-venue"><img src="/phoenix-mark.svg" alt="" width="16" height="17" />Trade on Phoenix</p>
      </header>
      {eligible.length ? (
        <div className="landing-market-groups">
          {groups.map(({ key, title, description, examples }) => {
            const markets = eligible.filter((m) => groupKey(m) === key);
            if (!markets.length) return null;
            const symbols = markets.map((m) => marketBase(m.market));
            const featured = [...new Set([...examples.filter((s) => symbols.includes(s)), ...symbols])].slice(0, 3);
            return (
              <article key={key}>
                <small>{markets.length} {markets.length === 1 ? 'market' : 'markets'}</small>
                <h3>{title}</h3>
                <p>{description}</p>
                <ul aria-label={title + ' to paper trade'}>
                  {featured.map((symbol) => (
                    <li key={symbol}>
                      <a href={'/terminal?view=workspace&new=1&market=' + encodeURIComponent(symbol + '-PERP')}
                         aria-label={'Paper trade ' + symbol + '-PERP'}>{symbol}</a>
                    </li>
                  ))}
                </ul>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="market-availability">
          <a href={'/terminal?market=' + encodeURIComponent(recordedMarket)}>Open {recordedMarket} in Terminal</a>
          <p>Inspect the Phoenix book or switch to the recorded tape.</p>
          <p role="status">
          {unavailable ? 'Current market availability could not be verified.' : catalog ? 'No markets are available for paper trading right now.' : null}
          {unavailable && <button type="button" onClick={() => { setFailed(false); setCatalog(undefined); setAttempt(n => n + 1); }}>Retry</button>}
          </p>
        </div>
      )}
    </section>
  );
}
