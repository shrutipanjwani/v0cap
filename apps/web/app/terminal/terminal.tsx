'use client';
import { useEffect, useRef, useState } from 'react';
import type { ArenaInstrument } from '@market-reps/arena-contract';
import { isArenaMarket } from '@market-reps/arena-contract';
import { requestArena } from '../arena-api';

const functions = [
  {
    code: 'W',
    title: 'Worksheet',
    keys: /worksheet|workspace|research|simulate|simulation|build|test|strategy|strategies|create|coingecko|funding|basis|momentum|breakout/i,
  },
  { code: 'MKT', title: 'Market viewer', keys: /market|live book|live depth/i },
  { code: 'ARENA', title: 'Public simulations', keys: /arena|public|everyone|rank/i },
  { code: 'GP', title: 'Recorded price graph', keys: /graph|chart|price history|midpoint/i },
  { code: 'TRACE', title: 'Decision trace', keys: /trace|skip|decision/i, market: 'SOL-PERP' },
  { code: 'BOOK', title: 'Book and fills', keys: /ladder|depth|book|fills?/i, market: 'BTC-PERP' },
  { code: 'TWAP', title: 'Execution comparison', keys: /twap|slice|execution cost/i, market: 'BTC-PERP' },
  { code: 'RUN', title: 'Strategy runners', keys: /runner|grid|rsi|ema|indicator/i, market: 'BTC-PERP' },
];
type Tab = { id: string; code: string; market: string; idea?: string };
type Pane = { tabs: Tab[]; active: string };
const tab = (code: string, market: string, idea?: string): Tab => ({
  id: crypto.randomUUID(),
  code,
  market,
  idea,
});
const initial: Pane[] = [{ active: 'initial', tabs: [{ id: 'initial', code: 'MKT', market: 'SOL-PERP' }] }];
function url(t: Tab) {
  if (t.code === 'MKT') return '/terminal/graph?mode=live&market=' + encodeURIComponent(t.market);
  if (t.code === 'GP') return '/terminal/graph?market=' + encodeURIComponent(t.market);
  if (t.code === 'W')
    return (
      '/workspace?market=' +
      encodeURIComponent(t.market) +
      (t.idea ? '&new=1&idea=' + encodeURIComponent(t.idea) : '')
    );
  return (
    {
      ARENA: '/arena',
      TRACE: '/round#decision-inspector',
      BOOK: '/workspace/fills',
      TWAP: '/workspace/execution',
      RUN: '/workspace/runners',
    } as Record<string, string>
  )[t.code];
}
function valid(data: unknown): data is Pane[] {
  return (
    Array.isArray(data) &&
    data.length > 0 &&
    data.length <= 4 &&
    data.every(
      (p) =>
        Array.isArray(p?.tabs) &&
        p.tabs.length > 0 &&
        p.tabs.length <= 12 &&
        p.tabs.some((t: Tab) => t.id === p.active) &&
        p.tabs.every(
          (t: Tab) =>
            typeof t?.id === 'string' &&
            isArenaMarket(t.market) &&
            functions.some((f) => f.code === t.code && (!f.market || f.market === t.market)) &&
            (!t.idea || typeof t.idea === 'string'),
        ),
    )
  );
}
export default function Terminal({ entryMarket }: { entryMarket?: string }) {
  const [panes, setPanes] = useState(initial),
    [ready, setReady] = useState(false),
    [focused, setFocused] = useState(0);
  const [instruments, setMarkets] = useState<string[]>(['SOL-PERP', 'BTC-PERP']),
    [market, choose] = useState('SOL-PERP');
  const [command, type] = useState(''),
    [hint, say] = useState('');
  const picker = useRef<HTMLDialogElement>(null),
    field = useRef<HTMLInputElement>(null),
    drag = useRef('');
  useEffect(() => {
    let restored = initial;
    try {
      const saved = JSON.parse(localStorage.getItem('v0cap.terminal.v1') ?? 'null');
      if (valid(saved)) restored = saved;
    } catch {}
    let paneIndex = 0;
    if (entryMarket && isArenaMarket(entryMarket)) {
      const existingPane = restored.findIndex((p) =>
        p.tabs.some((t) => t.code === 'MKT' && t.market === entryMarket),
      );
      const freePane = restored.findIndex((p) => p.tabs.length < 12);
      paneIndex = existingPane >= 0 ? existingPane : freePane >= 0 ? freePane : 0;
      const pane = restored[paneIndex];
      const existing = pane.tabs.find((t) => t.code === 'MKT' && t.market === entryMarket);
      if (existing || freePane >= 0) {
        const item = existing ?? tab('MKT', entryMarket);
        restored = restored.map((p, i) =>
          i === paneIndex ? { tabs: existing ? p.tabs : [...p.tabs, item], active: item.id } : p,
        );
      } else say('Close a tab to open another market.');
    }
    setPanes(restored);
    setFocused(paneIndex);
    choose(restored[paneIndex].tabs.find((t) => t.id === restored[paneIndex].active)!.market);
    setReady(true);
    const abort = new AbortController();
    void requestArena<{ markets: ArenaInstrument[] }>('/api/phoenix/markets', { signal: abort.signal })
      .then((v) => setMarkets(v.markets.map((m) => m.market)))
      .catch(() => {});
    const shortcut = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (!picker.current?.open) picker.current?.showModal();
        field.current?.focus();
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => {
      abort.abort();
      window.removeEventListener('keydown', shortcut);
    };
  }, [entryMarket]);
  useEffect(() => {
    if (ready)
      try {
        localStorage.setItem('v0cap.terminal.v1', JSON.stringify(panes));
      } catch {}
  }, [panes, ready]);
  function open(code: string, symbol = market, idea?: string) {
    const f = functions.find((f) => f.code === code)!;
    if (f.market && f.market !== symbol) {
      say(f.title + ' has recorded evidence for ' + f.market + '. Select that market to open it.');
      return;
    }
    const i = Math.min(focused, panes.length - 1),
      p = panes[i],
      exists = p.tabs.find((t) => t.code === code && t.market === symbol && t.idea === idea);
    if (!exists && p.tabs.length >= 12) {
      say('Close a tab to open another function.');
      return;
    }
    const next = exists ?? tab(code, symbol, idea);
    setPanes(
      panes.map((pane, j) =>
        j === i ? { tabs: exists ? pane.tabs : [...pane.tabs, next], active: next.id } : pane,
      ),
    );
    choose(symbol);
    say('');
    type('');
    picker.current?.close();
  }
  function run() {
    const q = command.trim();
    if (!q) return;
    const words: string[] = q.toUpperCase().match(/[A-Z0-9_-]+/g) ?? [];
    const symbol =
      instruments.find(
        (m) => words.includes(m.toUpperCase()) || words.includes(m.toUpperCase().replace(/-PERP$/, '')),
      ) ?? market;
    const explicit = words.find((w) => w.endsWith('-PERP'));
    if (explicit && !instruments.some((m) => m.toUpperCase() === explicit)) {
      say('This market is absent from the available Phoenix catalog.');
      return;
    }
    if (
      words.length === 1 &&
      instruments.some(
        (m) =>
          m.toUpperCase() === q.toUpperCase() || m.toUpperCase().replace(/-PERP$/, '') === q.toUpperCase(),
      )
    ) {
      open('MKT', symbol);
      return;
    }
    const exact = functions.find((f) => words[0] === f.code);
    const create = /\b(simulate|build|create|test|compare strategies)\b/i.test(q);
    const f =
      exact ??
      (create
        ? functions[0]
        : (functions.slice(1).find((f) => f.keys.test(q)) ?? functions.find((f) => f.keys.test(q))));
    if (!f) {
      say('Choose a function below, or enter a command such as BOOK BTC or simulate SOL momentum.');
      return;
    }
    open(f.code, symbol, create && f.code === 'W' ? q.slice(0, 120) : undefined);
  }
  function move(id: string, to: number, before?: string) {
    const from = panes.findIndex((p) => p.tabs.some((t) => t.id === id));
    if (from < 0 || before === id || to > panes.length || (to === panes.length && panes.length >= 4)) return;
    const item = panes[from].tabs.find((t) => t.id === id)!;
    const list = panes.map((p) => ({ ...p, tabs: p.tabs.filter((t) => t.id !== id) }));
    if (!list[to]) list.push({ tabs: [], active: id });
    if (list[to].tabs.length >= 12) return;
    const ix = list[to].tabs.findIndex((t) => t.id === before);
    list[to].tabs.splice(ix < 0 ? list[to].tabs.length : ix, 0, item);
    list[to].active = id;
    const target = list[to];
    const next = list.filter((p) => p.tabs.length);
    next.forEach((p) => {
      if (!p.tabs.some((t) => t.id === p.active)) p.active = p.tabs[0].id;
    });
    setPanes(next);
    setFocused(next.indexOf(target));
    choose(item.market);
  }
  function close(id: string) {
    const next = panes
      .map((p) => {
        const tabs = p.tabs.filter((t) => t.id !== id);
        return { tabs, active: p.active === id ? tabs[0]?.id : p.active };
      })
      .filter((p) => p.tabs.length);
    setPanes(next.length ? next : initial);
    setFocused(0);
    choose(next.length ? next[0].tabs.find((t) => t.id === next[0].active)!.market : 'SOL-PERP');
  }
  const query = command.trim().toLowerCase();
  const matchingMarkets = instruments.filter((m) => m.toLowerCase().includes(query));
  const searchedMarket = matchingMarkets.find(
    (m) => m.toLowerCase() === query || m.slice(0, -5).toLowerCase() === query,
  );
  const actionMarket = searchedMarket ?? market;
  const actions = functions.filter((f) =>
    searchedMarket
      ? !f.market || f.market === searchedMarket
      : (f.title + ' ' + f.code).toLowerCase().includes(query),
  );
  const watchlist = [...new Set([market, 'SOL-PERP', 'BTC-PERP', ...instruments])];
  return (
    <main className="terminal">
      <header className="terminal-tools">
        <b>Terminal</b>
        <button
          className="market-search"
          onClick={() => {
            type('');
            say('');
            picker.current?.showModal();
          }}
        >
          Search markets &amp; functions <kbd>⌘ / Ctrl K</kbd>
        </button>
        <dialog
          ref={picker}
          className="desk-picker"
          aria-label="Market search"
          onClose={() => {
            type('');
            say('');
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run();
            }}
          >
            <input
              ref={field}
              autoFocus
              aria-label="Search markets and functions"
              placeholder="Search SOL, BTC or a function…"
              value={command}
              onChange={(e) => type(e.target.value)}
            />
            <button type="button" onClick={() => picker.current?.close()}>
              Esc
            </button>
          </form>
          <div className="picker-results">
            <h3>Markets</h3>
            {matchingMarkets.slice(0, query ? 30 : 6).map((m) => (
              <button key={m} onClick={() => open('MKT', m)}>
                {m}
                <small>Phoenix perp</small>
              </button>
            ))}
            <h3>Functions</h3>
            {actions.map((f) => (
              <button key={f.code} onClick={() => open(f.code, f.market ?? actionMarket)}>
                {f.title}
                <small>
                  {f.market ?? actionMarket} · {f.code}
                </small>
              </button>
            ))}
          </div>
          {hint && <p role="status">{hint}</p>}
        </dialog>
      </header>
      <nav className="fn-strip" aria-label="Market actions">
        <button onClick={() => open('MKT', market)}>Market</button>
        <button onClick={() => open('W', market)}>Test a strategy</button>
        <button onClick={() => open('ARENA', market)}>Simulations</button>
        {market === 'SOL-PERP' && (
          <button onClick={() => open('TRACE', market)}>Inspect recorded decision</button>
        )}
        {market === 'BTC-PERP' && (
          <button onClick={() => open('BOOK', market)}>Inspect recorded fills</button>
        )}
      </nav>
      {hint && <p role="status">{hint}</p>}
      <div className="market-workstation">
        <aside className="market-watch">
          <h2>Market watch</h2>
          {watchlist.map((m) => (
            <button key={m} aria-pressed={m === market} onClick={() => open('MKT', m)}>
              {m}
            </button>
          ))}
        </aside>
        <div className="terminal-windows">
          {panes.map((p, i) => {
            const t = p.tabs.find((t) => t.id === p.active)!;
            return (
              <section
                key={i}
                className={'term-pane ' + (focused === i ? 'focused' : '')}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  move(drag.current, i);
                }}
              >
                <div className="term-tabs">
                  {p.tabs.map((t) => (
                    <button
                      key={t.id}
                      draggable
                      onDragStart={(e) => {
                        drag.current = t.id;
                        e.dataTransfer.setData('text/plain', t.id);
                      }}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        move(drag.current, i, t.id);
                      }}
                      aria-pressed={p.active === t.id}
                      onClick={() => {
                        setFocused(i);
                        choose(t.market);
                        setPanes(panes.map((p, j) => (j === i ? { ...p, active: t.id } : p)));
                      }}
                    >
                      {t.code} {t.code !== 'ARENA' && t.market.split('-')[0]}
                    </button>
                  ))}
                  <button aria-label="Close active tab" onClick={() => close(p.active)}>
                    ×
                  </button>
                </div>
                <iframe
                  title={(functions.find((f) => f.code === t.code)?.title ?? 'Function') + ' pane ' + (i + 1)}
                  src={url(t)}
                  className="terminal-function"
                  key={t.id}
                />
              </section>
            );
          })}
        </div>
      </div>
      {panes.length < 4 && (
        <button
          className="split-area"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            move(drag.current, panes.length);
          }}
          onClick={() => {
            const t = tab('ARENA', market);
            setPanes([...panes, { tabs: [t], active: t.id }]);
            setFocused(panes.length);
          }}
        >
          ＋ Split window <span>or drag a tab here</span>
        </button>
      )}
    </main>
  );
}
