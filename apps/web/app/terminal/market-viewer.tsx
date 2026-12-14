'use client';
import { useEffect, useState } from 'react';
import type { TerminalQuote } from '@market-reps/arena-contract';
import { requestArena } from '../arena-api';
import MarketPanel from './market-panel';

export default function MarketViewer({ market, live = false }: { market: string; live?: boolean }) {
  const [mode, setMode] = useState(live ? 'live' : 'recorded');
  return (
    <section className="market-viewer">
      <nav aria-label="Market data source">
        <button aria-pressed={mode === 'live'} onClick={() => setMode('live')}>
          Live book
        </button>
        {['SOL-PERP', 'BTC-PERP'].includes(market) && (
          <button aria-pressed={mode === 'recorded'} onClick={() => setMode('recorded')}>
            Recorded tape
          </button>
        )}
      </nav>
      <MarketFeed key={market + mode} market={market} live={mode === 'live'} />
    </section>
  );
}

function MarketFeed({ market, live }: { market: string; live: boolean }) {
  const [groups, set] = useState<TerminalQuote[][]>([]),
    [index, choose] = useState(0),
    [message, say] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const path = '/api/terminal/markets/' + encodeURIComponent(market);
    async function refresh() {
      try {
        if (live) {
          const quote = await requestArena<TerminalQuote>(path + '/book', { signal: abort.signal });
          if (abort.signal.aborted) return;
          set((groups) => {
            const history = groups[0] ?? [],
              previous = history.at(-1);
            if (
              previous &&
              (quote.at <= previous.at || quote.slot < previous.slot || quote.at - previous.at > 5000)
            )
              return [[quote]];
            return [[...history.slice(-119), quote]];
          });
        } else {
          const tape = await requestArena<{ segments: TerminalQuote[][] }>(path + '/chart', {
            signal: abort.signal,
          });
          if (abort.signal.aborted) return;
          set(tape.segments);
          choose(Math.max(0, tape.segments.flat().length - 1));
        }
        say('');
      } catch (error) {
        if (abort.signal.aborted) return;
        set([]);
        say(error instanceof Error ? error.message : 'Market data unavailable.');
      } finally {
        if (live && !abort.signal.aborted) timer = setTimeout(refresh, 2000);
      }
    }
    void refresh();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [market, live]);
  return (
    <MarketPanel
      market={market}
      groups={groups}
      index={live ? (groups[0]?.length ?? 0) - 1 : index}
      onIndex={live ? undefined : choose}
      message={message}
      source={live ? (groups.length ? 'Live · sampled' : 'Awaiting feed') : 'Recorded tape'}
    />
  );
}
