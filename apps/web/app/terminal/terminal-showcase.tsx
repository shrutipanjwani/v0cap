'use client';
import CoinGeckoSource from '../coingecko-source';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useEffect, useRef, useState } from 'react';
import type { SignalReading } from '@market-reps/arena-contract';

const LiveMarketPreview = dynamic(() => import('./live-market-preview'), {
  loading: () => <p className="preview-wait">Connecting to Phoenix…</p>,
});

type Example = {
  at: number;
  filled: number;
  net: number;
  momentum: SignalReading;
  basis: SignalReading;
};

const views = [
  { label: 'Trade decisions', question: 'Why did one strategy buy SOL while the other stayed flat?', action: 'Inspect this decision' },
  { label: 'Signal graph', question: 'Follow the same price move through two different sets of rules.', action: 'Explore signal graph' },
  { label: 'Order book & trades', question: 'See where liquidity sits and where trades actually fill on Phoenix.', action: 'Open live markets' },
  { label: 'Cross-venue pricing', question: 'Compare Phoenix with perp prices, basis and funding across venues.', action: 'Open live markets' },
];

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });
const observed = (r: SignalReading) => number.format(r.observed) + ' ' + r.unit;
const limit = (r: SignalReading) => (r.operator === 'gte' ? '≥ ' : '≤ ') + r.threshold + ' ' + r.unit;

function Decisions({ example: e }: { example: Example }) {
  return (
    <div className="preview-decisions">
      <h3>One price move, two decisions</h3>
      <div className="preview-checks">
        {[e.momentum, e.basis].map((r) => (
          <div key={r.name}>
            <div><small><CoinGeckoSource source={r.source} /></small>{r.name}</div>
            <div><small>Rule {limit(r)}</small>{observed(r)}</div>
            <strong data-tone={r.passed ? 1 : -1}>{r.passed ? 'Passed' : 'Blocked'}</strong>
          </div>
        ))}
      </div>
      <div className="preview-outcomes">
        <div>
          <small>Momentum only</small>
          <strong>Bought {number.format(e.filled)} SOL</strong>
          <span><b data-tone={Math.sign(e.net)}>{currency.format(e.net)}</b> after fees</span>
        </div>
        <div>
          <small>Momentum + basis filter</small>
          <strong>Skipped entry</strong>
          <span>$0.00 · No position</span>
        </div>
      </div>
    </div>
  );
}

function DecisionGraph({ example: e }: { example: Example }) {
  return (
    <div className="preview-graph">
      <div className="preview-nodes">
        <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
          <path d="M16 25H50 M16 75H50" />
          <path d="M50 25H84 M50 75H84 M60 25C70 25 63 75 74 75" />
        </svg>
        <div><small>Phoenix</small><strong>{e.momentum.name}</strong>{observed(e.momentum)}</div>
        <div><small><CoinGeckoSource /></small><strong>Basis range</strong>{observed(e.basis)}</div>
        {[e.momentum, e.basis].map((r, i) => (
          <div key={r.name}>
            <small>{i === 0 ? 'Momentum' : 'Basis filter'}</small><strong>{limit(r)}</strong>
            <span data-tone={r.passed ? 1 : -1}>{r.passed ? 'Passed' : 'Blocked'}</span>
          </div>
        ))}
        <div><small>Momentum only</small><strong>Buy SOL</strong>{number.format(e.filled)} filled</div>
        <div><small>Both rules</small><strong>Skip entry</strong>Basis too wide</div>
      </div>
    </div>
  );
}

export default function TerminalShowcase({ example, market }: { example: Example; market: string }) {
  const panel = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [readable, setReadable] = useState(false);
  const [auto, setAuto] = useState(true);
  const [view, setView] = useState(0);
  useEffect(() => {
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    function respectMotion() { if (motion.matches) setAuto(false); }
    respectMotion();
    motion.addEventListener('change', respectMotion);
    let ratio = 0;
    function update() {
      setVisible(ratio > 0 && !document.hidden);
      setReadable(ratio >= 0.5 && !document.hidden);
    }
    const observer = new IntersectionObserver(([entry]) => {
      ratio = entry.intersectionRatio;
      update();
    }, { threshold: [0, 0.5] });
    observer.observe(panel.current!);
    document.addEventListener('visibilitychange', update);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', update);
      motion.removeEventListener('change', respectMotion);
    };
  }, []);
  useEffect(() => {
    if (!auto || !readable) return;
    const timer = window.setInterval(() => setView(v => (v + 1) % views.length), 6000);
    return () => clearInterval(timer);
  }, [auto, readable]);

  const recorded = view < 2;
  const active = views[view];
  const timestamp = new Date(example.at).toISOString();
  return (
    <section className="terminal-showcase" id="terminal-preview" aria-labelledby="terminal-heading">
      <header className="showcase-intro">
        <h2 id="terminal-heading">Read the market. <em>Understand every trade.</em></h2>
        <p>Watch Phoenix markets in real time. Trace each trade decision back to the signals, liquidity and execution behind it.</p>
      </header>
      <div className="showcase-copy">
        <div className="showcase-views" role="group" aria-label="Market views">
          {views.map(({ label }, i) => (
            <button key={label} type="button" aria-pressed={view === i} aria-controls="terminal-evidence"
              onClick={() => { setAuto(false); setView(i); }}>
              {label}
              {auto && readable && view === i && <i aria-hidden="true" />}
            </button>
          ))}
        </div>
        <p>{active.question}</p>
        <Link className="showcase-link" onFocus={() => setAuto(false)} onMouseEnter={() => setAuto(false)}
          href={recorded ? '/terminal?view=signals&decision=' + example.at : '/terminal?market=' + encodeURIComponent(market)}>
          {active.action}
        </Link>
      </div>
      <div ref={panel} className="showcase-evidence" id="terminal-evidence" role="region" aria-label={active.label}
        onPointerDown={e => { if (!(e.target as Element).closest('button')) setAuto(false); }}>
        <header>
          <strong>{market}</strong><span>Phoenix</span>
          {recorded ? <small>Recorded · <time dateTime={timestamp}>{timestamp.slice(11, 19)} UTC</time></small>
            : <small>{view === 2 ? 'Live order book' : 'Venue snapshot'}</small>}
          <button type="button" onClick={() => setAuto(!auto)} aria-label={auto ? 'Pause previews' : 'Play previews'}>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
              <path d={auto ? 'M3 2h3v10H3zM8 2h3v10H8z' : 'M3 1l9 6-9 6z'} />
            </svg>
          </button>
        </header>
        {view === 0 && <Decisions example={example} />}
        {view === 1 && <DecisionGraph example={example} />}
        {!recorded && visible && <LiveMarketPreview market={market} venues={view === 3} />}
      </div>
    </section>
  );
}
