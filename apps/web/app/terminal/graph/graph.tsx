'use client';
import { useEffect, useState } from 'react';
import { requestArena } from '../../arena-api';
type Quote = { at: number; bid: number; ask: number };
const clock = (n: number) => new Date(n).toISOString().slice(11, 23);
export default function Graph({ market }: { market: string }) {
  const [groups, set] = useState<Quote[][]>([]),
    [index, choose] = useState(0),
    [error, fail] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    set([]);
    fail('');
    choose(0);
    void requestArena<{ segments: Quote[][] }>('/api/terminal/markets/' + encodeURIComponent(market) + '/chart', {
      signal: abort.signal,
    })
      .then((r) => {
        set(r.segments);
        choose(r.segments.flat().length - 1);
      })
      .catch((e) => {
        if (!abort.signal.aborted) fail(e.message);
      });
    return () => abort.abort();
  }, [market]);
  const all = groups.flat(),
    q = all[index],
    first = all[0],
    last = all.at(-1),
    mid = (q: Quote) => (q.ask + q.bid) / 2;
  const ys = all.map(mid),
    lo = Math.min(...ys),
    hi = Math.max(...ys);
  const x = (r: Quote) => ((r.at - first.at) / (last!.at - first.at || 1)) * 590 + 5,
    y = (r: Quote) => 150 - ((mid(r) - lo) / (hi - lo || 1)) * 135;
  return (
    <main className="market-graph">
      <p className="product-label">GP / PHOENIX / RECORDED</p>
      <h1>{market}</h1>
      {error ? (
        <p role="alert">{error}</p>
      ) : q && last ? (
        <>
          <h2>{mid(q).toLocaleString('en-US', { style: 'currency', currency: 'USD' })}</h2>
          <p>Midpoint · {clock(q.at)} UTC</p>
          <svg viewBox="0 0 600 166" role="img" aria-label="Recorded Phoenix midpoint by receipt time">
            {groups.map((g, i) => (
              <polyline
                key={i}
                points={g.map((q) => x(q) + ',' + y(q)).join(' ')}
                fill="none"
                stroke="#88dec8"
                strokeWidth="2"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            <circle cx={x(q)} cy={y(q)} r="4" fill="white" />
          </svg>
          <label>
            Inspect quote{' '}
            <input
              type="range"
              min={0}
              max={all.length - 1}
              value={index}
              onChange={(e) => choose(Number(e.target.value))}
            />
          </label>
          <p>
            Bid {q.bid} · Ask {q.ask} · {new Date(first.at).toISOString().slice(0, 10)} UTC
          </p>
        </>
      ) : (
        <p>Loading recorded quotes…</p>
      )}
    </main>
  );
}
