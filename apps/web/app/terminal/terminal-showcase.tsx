'use client';
import Link from 'next/link';
import { useState } from 'react';
import type { BookLevel, TerminalQuote } from '@market-reps/arena-contract';
import MarketPanel from './market-panel';

type Reading = {
  name: string;
  unit: string;
  source: string;
  observed: number | null;
  passed: boolean | null;
  operator: string;
  threshold: number;
};

const views = [
  { label: 'Order book depth', question: 'How much SOL is available on either side of the spread?' },
  { label: 'Price action', question: 'How did the midpoint move between strategy decisions?' },
  { label: 'Strategy signals', question: 'Did momentum and cross-venue pricing support an entry?' },
];

const format = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });
const volume = (levels: BookLevel[]) => levels.reduce((sum, [, size]) => sum + size, 0);

function DepthChart({ quote, base }: { quote: TerminalQuote; base: string }) {
  const { bids, asks, bid, ask } = quote;
  const mid = (bid + ask) / 2;
  const bidVolume = volume(bids);
  const askVolume = volume(asks);
  const maxVolume = Math.max(bidVolume, askVolume, 1);
  const span = Math.max(mid - bids[bids.length - 1][0], asks[asks.length - 1][0] - mid, 0.000001);
  const x = (price: number) => 300 + 294 * (price - mid) / span;

  function draw(levels: BookLevel[], color: string) {
    let total = 0;
    let path = 'M300 160';
    for (const [price, size] of levels) {
      total += size;
      path += ` H${x(price)} V${160 - 152 * total / maxVolume}`;
    }
    return (
      <g>
        <path d={path + ' V160 Z'} fill={color} fillOpacity=".22" />
        <path d={path} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </g>
    );
  }

  return (
    <div className="depth-preview">
      <h3>Cumulative market depth</h3>
      <p>Available {base} by price level</p>
      <svg viewBox="0 0 600 166" preserveAspectRatio="none" role="img" aria-label={`Bid and ask depth around the $${format.format(mid)} midpoint`}>
        {[8, 46, 84, 122, 160].map(y => <line key={y} x1="0" x2="600" y1={y} y2={y} stroke="#393939" strokeDasharray="3 5" />)}
        <line x1="300" x2="300" y1="0" y2="160" stroke="#666" strokeDasharray="3 5" />
        {draw(bids, 'var(--book-bid)')}
        {draw(asks, 'var(--book-ask)')}
      </svg>
      <div className="depth-prices"><span>${format.format(mid - span)}</span><span>Mid ${format.format(mid)}</span><span>${format.format(mid + span)}</span></div>
      <dl>
        <div><dt className="depth-bid-label">Bid depth</dt><dd>{format.format(bidVolume)} {base}</dd></div>
        <div><dt>Spread</dt><dd>${format.format(ask - bid)}</dd></div>
        <div><dt className="depth-ask-label">Ask depth</dt><dd>{format.format(askVolume)} {base}</dd></div>
      </dl>
    </div>
  );
}

export default function TerminalShowcase({
  frames,
  market,
}: {
  market: string;
  frames: { quote: TerminalQuote; readings: Reading[]; result: string }[];
}) {
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      frames.findIndex((f) => f.result === 'closed'),
    ),
  );
  const [view, setView] = useState(0);
  const frame = frames[index];
  if (!frame) return null;
  return (
    <section className="terminal-showcase" id="terminal-preview" aria-labelledby="terminal-heading">
      <header className="showcase-intro">
        <h2 id="terminal-heading">Read the <em>market.</em></h2>
        <p>Explore the Phoenix order book, follow the midpoint and check the signals behind a strategy decision.</p>
      </header>
      <div className="showcase-copy">
        <div className="showcase-views" role="group" aria-label="Market views">
          {views.map(({ label }, i) => (
            <button key={label} type="button" aria-pressed={view === i} aria-controls="terminal-evidence" onClick={() => setView(i)}>
              {label}
            </button>
          ))}
        </div>
        <p>{views[view].question}</p>
        <Link className="showcase-link" href={{ pathname: '/terminal', query: { market } }}>Open terminal</Link>
      </div>
      <div className="showcase-evidence" id="terminal-evidence" role="region" aria-label={views[view].label}>
        {view === 1 ? (
          <MarketPanel market={market} groups={[frames.map(f => f.quote)]} index={index} source="Recorded round" />
        ) : (
          <>
            <header><strong>{market}</strong><span>Phoenix</span><small>Recorded round</small></header>
            {view === 0 ? <DepthChart quote={frame.quote} base={market.replace(/-PERP$/, '')} /> : (
              <div className="signal-preview">
                <h3>Entry conditions</h3>
                {frame.readings.map(r => (
                  <div className="signal-reading" key={r.name}>
                    <span>{r.source}</span>
                    <h4>{r.name}</h4>
                    <strong>{r.observed == null ? 'Unavailable' : format.format(r.observed) + ' ' + r.unit}</strong>
                    <p>Requires {r.operator === 'gte' ? 'at least' : 'at most'} {r.threshold} {r.unit} · {r.passed == null ? 'Pending' : r.passed ? 'Passed' : 'Held'}</p>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
        <label className="showcase-scrubber">
          <span>Snapshot {index + 1} of {frames.length}</span>
          <input type="range" aria-label="Inspect recorded snapshot" min={0} max={frames.length - 1} value={index} onChange={e => setIndex(Number(e.target.value))} />
          <time dateTime={new Date(frame.quote.at).toISOString()}>{new Date(frame.quote.at).toISOString().slice(11, 19)} UTC</time>
        </label>
      </div>
    </section>
  );
}
