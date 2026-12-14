'use client';
import type { BookLevel, TerminalQuote } from '@market-reps/arena-contract';
import './market-panel.css';

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 8 });
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
const notional = (levels: BookLevel[]) => levels.reduce((usd, [price, size]) => usd + price * size, 0);
const clock = (at: number) => new Date(at).toISOString().slice(11, 23);
const mid = (q: TerminalQuote) => (q.bid + q.ask) / 2;

export default function MarketPanel({
  market,
  groups,
  index,
  onIndex,
  source,
  message,
}: {
  market: string;
  groups: TerminalQuote[][];
  index: number;
  onIndex?: (i: number) => void;
  source: string;
  message?: string;
}) {
  const quotes = groups.flat(),
    q = quotes[index],
    first = quotes[0],
    last = quotes.at(-1);
  const mids = quotes.map(mid);
  const low = Math.min(...mids),
    high = Math.max(...mids);
  const x = (p: TerminalQuote) => 5 + (590 * (p.at - first.at)) / ((last?.at ?? first.at) - first.at || 1);
  const y = (p: TerminalQuote) => (low === high ? 96 : 180 - (164 * (mid(p) - low)) / (high - low));
  const base = market.slice(0, -5);
  const maxSize = q ? Math.max(...[...q.bids, ...q.asks].map((level) => level[1])) : 0;
  const bestBidSize = q?.bids[0]?.[1] ?? 0,
    bestAskSize = q?.asks[0]?.[1] ?? 0;
  function levels(side: string, entries: BookLevel[]) {
    return entries.map(([price, size]) => (
      <div className={'depth-level ' + side} key={price}>
        <i style={{ width: (100 * size) / maxSize + '%' }} />
        <span>{number.format(price)}</span>
        <span>{number.format(size)}</span>
      </div>
    ));
  }
  return (
    <section className="market-panel" aria-label={market + ' market viewer'}>
      <header>
        <strong>{market}</strong>
        <span>Phoenix</span>
        <small>{source}</small>
      </header>
      <div className="market-grid">
        <div className="market-price">
          <div className="desk-caption">Midpoint / USD</div>
          <strong className="desk-price">{q ? number.format(mid(q)) : '…'}</strong>
          {q && last ? (
            <>
              <div className="desk-chart">
                <svg
                  viewBox="0 0 600 196"
                  preserveAspectRatio="none"
                  role="img"
                  aria-label={market + ' midpoint by receipt time'}
                >
                  {[16, 70, 125, 180].map((h) => (
                    <line key={h} x1="0" x2="600" y1={h} y2={h} stroke="#313740" strokeDasharray="2 5" />
                  ))}
                  {groups.map((g) => (
                    <g key={g[0].at}>
                      {g.length === 1 ? (
                        <circle cx={x(g[0])} cy={y(g[0])} r="2" fill="#a8cbfa" />
                      ) : (
                        <polyline
                          points={g.map((p) => x(p) + ',' + y(p)).join(' ')}
                          fill="none"
                          stroke="#a8cbfa"
                          strokeWidth="2"
                          vectorEffect="non-scaling-stroke"
                        />
                      )}
                    </g>
                  ))}
                  <line x1={x(q)} x2={x(q)} y1="0" y2="195" stroke="#ffffff55" strokeDasharray="3 5" />
                  <circle cx={x(q)} cy={y(q)} r="4" fill="#d4e7ff" />
                </svg>
                <div className="price-axis">
                  {high === low ? (
                    <span>{number.format(high)}</span>
                  ) : (
                    <>
                      <span>{number.format(high)}</span>
                      <span>{number.format(low)}</span>
                    </>
                  )}
                </div>
              </div>
              <div className="desk-times">
                <span>{clock(first.at)}</span>
                <span>{clock(last.at)} UTC</span>
              </div>
              {onIndex && (
                <label className="desk-scrub">
                  Inspect quote{' '}
                  <input
                    aria-label="Inspect quote"
                    type="range"
                    min="0"
                    max={quotes.length - 1}
                    value={index}
                    onChange={(e) => onIndex(Number(e.target.value))}
                  />
                </label>
              )}
            </>
          ) : (
            <p role="status">{message || 'Waiting for a two-sided book…'}</p>
          )}
        </div>
        <div className="market-depth">
          <div className="desk-caption">Order book</div>
          <div className="depth-head">
            <span>Price / USD</span>
            <span>Size / {base}</span>
          </div>
          {q ? (
            <>
              {levels('ask', [...q.asks].reverse())}
              <div className="depth-spread">
                <span>Spread</span>
                <strong>{number.format(q.ask - q.bid)} USD · {((q.ask - q.bid) / mid(q) * 10_000).toFixed(2)} bps</strong>
              </div>
              {levels('bid', q.bids)}
              <dl className="book-notional">
                <div><dt>Visible asks · {q.asks.length} levels</dt><dd>{dollars.format(notional(q.asks))}</dd></div>
                <div><dt>Visible bids · {q.bids.length} levels</dt><dd>{dollars.format(notional(q.bids))}</dd></div>
              </dl>
            </>
          ) : (
            <p>Awaiting depth</p>
          )}
        </div>
      </div>
      <footer>
        <span>
          Book slot <b>{q?.slot.toLocaleString('en-US') ?? '…'}</b>
        </span>
        <span>
          Top-of-book bid share{' '}
          <b>{q ? ((100 * bestBidSize) / (bestBidSize + bestAskSize)).toFixed(1) + '%' : '…'}</b>
        </span>
        {q && (
          <time dateTime={new Date(q.at).toISOString()}>
            {new Date(q.at).toISOString().slice(0, 10)} · {clock(q.at)} UTC
          </time>
        )}
      </footer>
    </section>
  );
}
