'use client';

import { useState } from 'react';
import initial from '../../btc-twap.json';
import { requestArena } from '../../arena-api';

const money = (n: number | null) => n === null ? 'Unavailable' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const clock = (at: number) => new Date(at).toISOString().slice(11, 23);
type Report = typeof initial;
export default function ExecutionDesk() {
  const [report, setReport] = useState(initial);
  const [count, setCount] = useState(String(initial.twap.terms.slices));
  const [which, setWhich] = useState<'immediate' | 'twap'>('twap');
  const [index, setIndex] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const { immediate, twap } = report;
  const run = report[which];
  const selected = run.ledger[index];
  const scale = 10 ** run.terms.baseLotsDecimals;
  const base = (lots: string) => Number(lots) / scale;
  const symbol = run.terms.market.replace(/-PERP$/, '');
  const qty = (lots: string) => base(lots).toFixed(run.terms.baseLotsDecimals);
  async function replay() {
    setPending(true);
    setError('');
    try {
      const next = await requestArena<Report>('/api/paper/compare-execution', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ slices: Number(count) }) });
      setIndex(0);
      setWhich('twap');
      setReport(next);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Replay unavailable.'); }
    finally { setPending(false); }
  }
  return <article className="fill-round execution-study">
    <header className="fill-heading"><p className="fill-context">{run.terms.market} / Phoenix / Paper</p>
      <h1>Cross now or work the order?</h1>
      <p>{report.strategy} triggered a {qty(run.terms.quantityLots)} {symbol} buy. Compare one immediate order with timed slices on the same recorded book.</p></header>
    <form className="exec-controls" onSubmit={event => { event.preventDefault(); void replay(); }}>
      <label>Slices over 30 seconds <input type="number" min="2" max="30" required value={count} onChange={e => setCount(e.target.value)} /></label>
      <button type="submit" disabled={pending}>{pending ? 'Replaying…' : 'Run comparison'}</button>
    </form>{error && <p role="alert">{error}</p>}
    <section className="exec-results" aria-label="Execution comparison"><table><thead><tr><th>Execution</th><th>Shortfall</th><th>Filled ({symbol})</th><th>Unfilled</th><th>Average price</th><th>Fees</th></tr></thead>
      <tbody>{([['Immediate', immediate], [`TWAP · ${twap.terms.slices} slices`, twap]] as const).map(([label, row]) => <tr key={label}>
        <th>{label}</th><td>{money(row.shortfallUsd)}</td><td>{qty(row.filledLots)}</td><td>{qty(row.remainingLots)}</td><td>{money(row.vwapUsd)}</td><td>{money(row.feesUsd)}</td></tr>)}</tbody></table></section>
    <p className="exec-note">Shortfall includes taker fees and values any unfilled quantity at the common deadline midpoint. Lower is better.</p>
    <div className="fill-toolbar"><div className="mode-control" role="group" aria-label="Execution schedule">
      {(['immediate', 'twap'] as const).map(key => <button key={key} aria-pressed={which === key} onClick={() => { setWhich(key); setIndex(0); }}>
        {key === 'twap' ? 'TWAP slices' : 'Immediate order'}</button>)}</div>
      <time>{new Date(run.terms.start).toISOString().slice(0,10)} UTC</time></div>
    <div className="fill-widgets"><section className="fill-widget"><header><h2>Child orders</h2><small>{run.ledger.length} submitted or skipped</small></header>
      <ol>{run.ledger.map(row => <li key={row.index}><button className="fill-event" aria-pressed={index === row.index} onClick={() => setIndex(row.index)}>
        <time>{clock(row.decisionAt)}</time><span>{row.reason}</span><small>{qty(row.filledLots)}</small></button></li>)}</ol>
      <div className="fill-selection"><span>Price for {qty(selected.requestedLots)} {symbol} at decision</span>
        <strong>{selected.signalPriceUsd === null ? 'Full size unavailable' : money(selected.signalPriceUsd)}</strong>
        <p>{selected.coveredAtDecision === null ? 'Decision book unavailable' : qty(selected.coveredAtDecision) + ' ' + symbol + ' covered'} · limit {money(Number(run.terms.capQuoteLots) / 1e6)}</p>
      </div></section>
      <section className="fill-widget fill-book"><header><h2>At order arrival</h2><small>{clock(selected.arrivalAt)} UTC</small></header>
        <table><thead><tr><th>Ask · USD</th><th>Displayed</th><th>Available</th><th>Filled · {symbol}</th></tr></thead>
          <tbody>{selected.levels.map(level => <tr key={level.price}><td>{money(level.price)}</td><td>{qty(level.displayedLots)}</td><td>{qty(level.availableLots)}</td><td>{qty(level.usedLots)}</td></tr>)}</tbody></table>
        {!selected.levels.length && <p className="fill-book-age">{selected.reason}</p>}
        <p className="fill-book-age">Book age {selected.arrivalAgeMs ?? 'unknown'} ms · {run.terms.bookMaxAgeMs} ms cutoff · slot {selected.slot ?? 'unavailable'}</p>
      </section></div>
    <footer className="fill-footer"><details><summary>Locked comparison terms</summary><dl>
      <dt>Frozen entry rule</dt><dd>{report.rule}</dd><dt>Benchmark at signal</dt><dd>{money(run.startMidUsd)}</dd><dt>Deadline midpoint</dt><dd>{money(run.deadlineMidUsd)}</dd>
      <dt>Price cap / simulated latency</dt><dd>{report.capBps} bps / {run.terms.latencyMs} ms</dd><dt>Strategy fingerprint</dt><dd>{run.terms.signalHash}</dd>
      <dt>Tape hash</dt><dd>{run.terms.tapeHash}</dd><dt>Execution ledger</dt><dd>{run.ledgerHash}</dd></dl></details><a href="/workspace/runners">Replay grid and indicator strategies</a></footer>
  </article>;
}
