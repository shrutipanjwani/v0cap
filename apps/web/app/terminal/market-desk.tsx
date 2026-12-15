'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { isArenaMarket, type ArenaInstrument, type TerminalTicker } from '@market-reps/arena-contract';
import { requestArena } from '../arena-api';
import MarketViewer, { type Sample } from './market-viewer';
import { MarketPicker, Icon } from './market-picker';

const storage = 'v0cap.markets.v2';
const widgetNames = {
  depth: 'Order book',
  trades: 'Recent trades',
  signals: 'Signal graph',
  context: 'CoinGecko',
};
export type Widgets = Record<keyof typeof widgetNames, boolean>;
const defaults: Widgets = { depth: true, trades: true, signals: true, context: true };
const fallback: ArenaInstrument[] = (['SOL-PERP', 'BTC-PERP'] as const).map((market, i) => ({
  market,
  name: i ? 'Bitcoin' : 'Solana',
  aliases: [],
  assetClass: 'crypto',
  paperBlocker: null,
  sharedReplay: true,
  coinGeckoId: i ? 'bitcoin' : 'solana',
}));
export type Cursor = { at: number; frames: Map<string, Sample[]>; source: string; index: number };
const unique = (items: unknown[]) => [...new Set(items.filter(isArenaMarket))];
function restore(entry?: string) {
  let symbols: string[] = [],
    favorites: string[] = [],
    widgets = { ...defaults },
    stack = false;
  try {
    const saved = JSON.parse(localStorage.getItem(storage) ?? 'null');
    if (saved) {
      symbols = unique(saved.symbols);
      favorites = unique(saved.favorites);
      for (const k of Object.keys(defaults) as (keyof Widgets)[]) widgets[k] = saved.widgets?.[k] !== false;
      stack = saved.stack === true;
    } else {
      const panes = JSON.parse(localStorage.getItem('v0cap.terminal.v1') ?? '[]');
      symbols = unique(
        panes.flatMap((p: { tabs: { code: string; market: string }[] }) =>
          p.tabs.filter((t) => t.code === 'MKT').map((t) => t.market),
        ),
      );
    }
  } catch {}
  if (entry && isArenaMarket(entry)) symbols = [entry, ...symbols.filter((s) => s !== entry)];
  return { symbols: symbols.length ? symbols.slice(0, 4) : ['SOL-PERP'], favorites, widgets, stack };
}
export default function MarketDesk({ entryMarket }: { entryMarket?: string }) {
  const [layout, set] = useState({
    symbols: [entryMarket && isArenaMarket(entryMarket) ? entryMarket : 'SOL-PERP'] as string[],
    favorites: [] as string[],
    widgets: defaults,
    stack: false,
  });
  const { symbols, widgets, favorites, stack } = layout;
  const [ready, start] = useState(false),
    [instruments, list] = useState(fallback),
    [stale, cache] = useState(false);
  const [tickers, update] = useState(new Map<string, TerminalTicker>()),
    [picker, open] = useState<number | null>(null);
  const [cursor, pin] = useState<Cursor>(),
    [focus, expand] = useState('');
  const buffers = useRef(new Map<string, Sample[]>());
  const register = useCallback((market: string, frames?: Sample[]) => {
    if (frames) buffers.current.set(market, frames);
    else buffers.current.delete(market);
  }, []);
  const menus = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    set(restore(entryMarket));
    start(true);
  }, [entryMarket]);
  useEffect(() => {
    if (ready)
      try {
        localStorage.setItem(storage, JSON.stringify(layout));
      } catch {}
  }, [layout, ready]);
  useEffect(() => {
    const c = new AbortController();
    function catalog() {
      void requestArena<{ markets: ArenaInstrument[]; stale: boolean }>('/api/phoenix/markets', {
        signal: c.signal,
      })
        .then((r) => {
          list(r.markets);
          cache(r.stale);
        })
        .catch(() => cache(true));
    }
    catalog();
    const timer = setInterval(catalog, stale ? 12000 : 60000);
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        open(0);
      }
      if (e.key === 'Escape' && menus.current) menus.current.open = false;
    };
    const close = (e: PointerEvent) => {
      if (menus.current && !menus.current.contains(e.target as Node)) menus.current.open = false;
    };
    window.addEventListener('keydown', key);
    document.addEventListener('pointerdown', close);
    return () => {
      c.abort();
      clearInterval(timer);
      window.removeEventListener('keydown', key);
      document.removeEventListener('pointerdown', close);
    };
  }, [stale]);
  useEffect(() => {
    if (picker === null) return;
    const c = new AbortController();
    function refresh() {
      void requestArena<{ tickers: TerminalTicker[] }>('/api/terminal/tickers', { signal: c.signal })
        .then((r) => update(new Map(r.tickers.map((t) => [t.market, t]))))
        .catch(() => {});
    }
    refresh();
    const timer = setInterval(refresh, 10000);
    return () => {
      c.abort();
      clearInterval(timer);
    };
  }, [picker]);
  function replace(next: string[]) {
    pin(undefined);
    expand('');
    set({ ...layout, symbols: next });
    window.history.replaceState(null, '', '/terminal?market=' + encodeURIComponent(next[0]));
  }
  function choose(market: string) {
    if (picker === null) return;
    const next = symbols.slice(),
      existing = next.indexOf(market);
    if (existing >= 0 && picker === next.length) {
      expand(market);
      open(null);
      return;
    }
    if (existing >= 0) next[existing] = next[picker];
    next[picker] = market;
    replace(next);
    open(null);
  }
  function freeze(source: string, index: number) {
    const frames = cursor?.frames ?? new Map(buffers.current);
    const point = frames.get(source)?.[index];
    if (point) pin({ source, index, frames, at: point.quote.at });
  }
  const multi = symbols.length > 1;
  return (
    <main className="md-desk md-view">
      <div className="mk-tools">
        {symbols.length < 4 && (
          <button onClick={() => open(symbols.length)}>
            <Icon path="M12 5v14M5 12h14" />
            Add market
          </button>
        )}
        {multi && (
          <button
            aria-pressed={!!cursor}
            onClick={() => {
              if (cursor) {
                pin(undefined);
                return;
              }
              const latest = symbols.map((s) => buffers.current.get(s)?.at(-1)?.quote.at ?? 0);
              if (latest.some(Boolean)) {
                const i = latest.indexOf(Math.max(...latest));
                freeze(symbols[i], buffers.current.get(symbols[i])!.length - 1);
              }
            }}
          >
            {cursor ? 'Resume all' : 'Freeze all'}
          </button>
        )}
        {cursor && multi && (
          <span className="mk-clock">{new Date(cursor.at).toISOString().slice(11, 23)} UTC</span>
        )}
        <div className="mk-spacer" />
        <Link href="/terminal?view=signals">Trade decisions</Link>
        <details ref={menus} className="mk-layout">
          <summary aria-label="Layout" title="Layout">
            <Icon path="M3 4h18v16H3zM15 4v16M3 13h12" />
          </summary>
          <div>
            <small>Arrangement</small>
            <div className="mk-switch">
              <button aria-pressed={!stack} onClick={() => set({ ...layout, stack: false })}>
                Grid
              </button>
              <button aria-pressed={stack} onClick={() => set({ ...layout, stack: true })}>
                Stack
              </button>
            </div>
            <small>Widgets</small>
            {(Object.keys(defaults) as (keyof Widgets)[]).map((k) => (
              <label key={k}>
                <input
                  type="checkbox"
                  checked={widgets[k]}
                  onChange={() => set({ ...layout, widgets: { ...widgets, [k]: !widgets[k] } })}
                />
                {widgetNames[k]}
              </label>
            ))}
            <button onClick={() => set({ ...layout, widgets: defaults, stack: false })}>Reset layout</button>
          </div>
        </details>
      </div>
      <div className="mk-workspace" data-grid={multi && !focus && !stack}>
        {ready &&
          symbols.map((market, i) => (
            <div hidden={!!focus && focus !== market} className="mk-slot" key={market}>
              <MarketViewer
                market={market}
                widgets={widgets}
                register={register}
                cursor={cursor}
                freeze={freeze}
                resume={() => pin(undefined)}
                name={instruments.find((m) => m.market === market)?.name}
                pick={() => open(i)}
                close={multi ? () => replace(symbols.filter((s) => s !== market)) : undefined}
                focus={multi ? () => expand(focus ? '' : market) : undefined}
                expanded={!!focus}
              />
            </div>
          ))}
      </div>
      {picker !== null && (
        <MarketPicker
          instruments={instruments}
          tickers={tickers}
          stale={stale}
          current={symbols[picker]}
          opened={symbols}
          favorites={favorites}
          save={(favorites) => set({ ...layout, favorites })}
          select={choose}
          dismiss={() => open(null)}
        />
      )}
    </main>
  );
}
