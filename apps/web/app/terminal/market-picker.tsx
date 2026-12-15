'use client';
import { useEffect, useRef, useState } from 'react';
import type { ArenaInstrument, TerminalTicker } from '@market-reps/arena-contract';

export const money = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 8,
});
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });
export const usd = (n: number | null | undefined) => (n == null ? '–' : '$' + compact.format(n));
export const pct = (n: number | null | undefined) =>
  n == null ? '–' : (n > 0 ? '+' : '') + n.toFixed(2) + '%';
export const funding = (n: number | null | undefined) => (n == null ? '–' : n.toFixed(6) + '%');
export const oi = (t?: TerminalTicker) =>
  t && t.openInterestBase != null ? t.mark * t.openInterestBase : null;
export const time = (at: number) => new Date(at).toISOString().slice(11, 19);
export function Icon({ path, size = 16 }: { path: string; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}
const keys = ['market', 'mark', 'changePct', 'volumeUsd', 'oi', 'fundingRate'] as const;
type Sort = (typeof keys)[number];
const labels = ['Market', 'Mark price', '24h', '24h volume', 'Open interest', 'Funding / 1h'];
export function MarketPicker({
  instruments,
  tickers,
  favorites,
  save,
  select,
  dismiss,
  current,
  opened,
  stale,
}: {
  instruments: ArenaInstrument[];
  tickers: Map<string, TerminalTicker>;
  favorites: string[];
  save: (favorites: string[]) => void;
  select: (symbol: string) => void;
  dismiss: () => void;
  current: string;
  opened: string[];
  stale: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, search] = useState(''),
    [filter, choose] = useState('All'),
    [sort, order] = useState<Sort>('volumeUsd'),
    [asc, reverse] = useState(false);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector('input')?.focus();
    return () => el.close();
  }, []);
  const asset = (m: ArenaInstrument) => m.assetClass.charAt(0).toUpperCase() + m.assetClass.slice(1);
  const filters = ['All', 'Favorites', ...Array.from(new Set(instruments.map(asset))).sort()];
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  function value(m: ArenaInstrument) {
    const t = tickers.get(m.market);
    return sort === 'market' ? m.market : sort === 'oi' ? oi(t) : t?.[sort];
  }
  const matches = instruments
    .filter(
      (m) =>
        (filter === 'All' || (filter === 'Favorites' ? favorites.includes(m.market) : asset(m) === filter)) &&
        [m.market, m.name, ...m.aliases].some((v) => norm(v).includes(norm(query))),
    )
    .sort((a, b) => {
      const x = value(a),
        y = value(b);
      if (x == null || y == null) return Number(x == null) - Number(y == null);
      const compare =
        typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
      return asc ? compare : -compare;
    });
  const first = matches.find((m) => norm(m.market.slice(0, -5)) === norm(query)) ?? matches[0];
  const updated = Math.max(0, ...Array.from(tickers.values(), (t) => t.at));
  return (
    <dialog
      ref={dialog}
      className="mk-dialog"
      aria-label="Phoenix markets"
      onCancel={dismiss}
      onClick={(e) => {
        if (e.target === dialog.current) dismiss();
      }}
    >
      <div className="mk-inner">
        <div className="mk-search">
          <Icon path="M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0" size={19} />
          <input
            aria-label="Search markets"
            value={query}
            placeholder="Search by symbol or name"
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && first) select(first.market);
            }}
          />
          <button onClick={dismiss} aria-label="Close market picker">
            Esc
          </button>
        </div>
        <div className="mk-filters">
          {filters.map((f) => (
            <button key={f} aria-pressed={filter === f} onClick={() => choose(f)}>
              {f}
            </button>
          ))}
        </div>
        <div className="mk-list" key={query + filter + sort + asc}>
          <div className="mk-row mk-labels">
            <span />
            {keys.map((k, i) => (
              <button
                key={k}
                aria-pressed={sort === k}
                onClick={() => {
                  reverse(k === sort ? !asc : k === 'market');
                  order(k);
                }}
              >
                {labels[i]}
                {sort === k ? (asc ? ' ↑' : ' ↓') : ''}
              </button>
            ))}
          </div>
          {matches.map((m) => {
            const t = tickers.get(m.market),
              star = favorites.includes(m.market),
              added = opened.includes(m.market);
            return (
              <div key={m.market} className="mk-row" data-current={m.market === current}>
                <button
                  className="mk-star"
                  aria-label={'Favorite ' + m.market}
                  aria-pressed={star}
                  onClick={() =>
                    save(star ? favorites.filter((s) => s !== m.market) : [...favorites, m.market])
                  }
                >
                  <Icon path="M12 2l3 6.4 7 .9-5 5 1.3 7L12 18l-6.3 3.3L7 14.3l-5-5 7-.9z" />
                </button>
                <button
                  className="mk-option"
                  onClick={() => select(m.market)}
                  aria-label={'Select ' + m.market}
                >
                  <span>
                    <b>{m.market}</b>
                    {added && <i title="Open in workspace" />}
                    <small>{m.name}</small>
                  </span>
                  <span>{t ? money.format(t.mark) : '–'}</span>
                  <span data-tone={Math.sign(t?.changePct ?? 0)}>{pct(t?.changePct)}</span>
                  <span>{usd(t?.volumeUsd)}</span>
                  <span>{usd(oi(t))}</span>
                  <span>{funding(t?.fundingRate)}</span>
                </button>
              </div>
            );
          })}
          {!matches.length && (
            <div className="mk-none">
              {filter === 'Favorites' && !favorites.length
                ? 'Star a market to keep it here.'
                : 'No markets found.'}
            </div>
          )}
        </div>
        <div className="mk-foot">
          <span>
            Phoenix · {matches.length} markets{stale ? ' · Cached catalog' : ''}
          </span>
          <span>{updated ? time(updated) + ' UTC' : 'Stats unavailable'}</span>
        </div>
      </div>
    </dialog>
  );
}
