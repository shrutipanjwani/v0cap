'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import receipt from '../../btc-rehearsal.json';

const price = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 });
const day = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', dateStyle: 'medium' });
const num = (value: string) => Number(value) / 1e6;
const { scenario, spec } = receipt;
const recorded = receipt.observedEvents.map(({event, bookAt}) => {
  const order = receipt.quotes.find(row => row.clientId === event.clientOrderId)!;
  const label = event.kind === 'intent' ? 'Review post-only quote' : event.kind === 'paper-accepted' ? 'Paper acknowledgment' :
    event.kind === 'paper-fill' ? 'Modeled fill' : event.reason === 'expired' ? 'Quote expired' : event.reason ?? 'Quote ended';
  return { label, at: event.at, orderId: order.clientId, side: order.side, limit: order.price, bookAt };
});
const contingency = scenario.trace.map(({ label, event, position }, i) => {
  const order = scenario.final.orders.find(row => row.orderId === event.orderId)!;
  return { label, at: event.receivedAt, orderId: event.orderId, side: order.side,
    limit: num(order.limitPriceQuoteLotsPerUnit), position, bookAt: receipt.scenarioBooks[i] };
});

export default function PaperDesk() {
  const [mode, setMode] = useState<'recorded' | 'scenario'>('recorded');
  const [index, setIndex] = useState(0);
  const actual = mode === 'recorded';
  const events = actual ? recorded : contingency;
  const selected = events[index];
  const book = receipt.books.find(frame => frame.receivedAt === selected.bookAt)!;
  const fills = receipt.outcomes.reduce((sum, order) => sum + Number(order.filledBaseLots), 0);
  useEffect(() => {
    function restore() {
      const match = /^#(recorded|scenario)-(\d+)$/.exec(window.location.hash);
      const nextMode = match?.[1] === 'scenario' ? 'scenario' : 'recorded';
      const nextIndex = Number(match?.[2] ?? 1) - 1;
      setMode(nextMode);
      setIndex(nextIndex >= 0 && nextIndex < (nextMode === 'recorded' ? recorded : contingency).length ? nextIndex : 0);
    }
    restore();
    window.addEventListener('hashchange', restore);
    return () => window.removeEventListener('hashchange', restore);
  }, []);
  function select(next: typeof mode, eventIndex: number) {
    setMode(next);
    setIndex(eventIndex);
    window.history.replaceState(window.history.state, '', '#' + next + '-' + (eventIndex + 1));
  }
  const lot = 1 / 10 ** spec.baseLotsDecimals;
  const bids = book.bids;
  const asks = book.asks;
  const peak = Math.max(...[...asks, ...bids].map(level => level[1]));
  const spread = asks[0][0] - bids[0][0];
  const expired = receipt.outcomes.filter(row => row.endedReason === 'expired').length;
  const summary = actual ? (expired === 2 ? 'Both quotes expired.' : `${fills} maker lots filled.`) :
    (scenario.final.positionBaseLots === '0' ? 'One side filled. Back to flat.' : 'The close left an open position.');
  function depthRow([level, size]: number[], side: 'ask' | 'bid') {
    const atLimit = level === selected.limit;
    return <tr key={level} className={side}>
      <td>{side === 'bid' ? 'Bid' : 'Ask'}</td><td>{price.format(level)}</td>
      <td className="depth-size"><i aria-hidden="true" style={{width: (size / peak * 100) + '%'}} /><span>{size.toFixed(spec.baseLotsDecimals)}</span></td>
      <td>{atLimit && <span className="limit-tag">Limit</span>}</td>
    </tr>;
  }
  return <article className="fill-round">
    <header className="fill-heading">
      <p className="fill-context">{spec.symbol}-PERP <span>/</span> Phoenix <span>/</span> Paper replay</p>
      <h1>{summary}</h1>
      <p>{actual ? `The displayed-depth model filled ${fills} of 2 lots. Each post-only quote was ${lot} ${spec.symbol}.` :
        'This rehearsal assumes a bid fill, cancels the ask and tests a reduce-only exit against recorded depth.'}</p>
    </header>
    <div className="fill-toolbar"><div className="mode-control" role="group" aria-label="Evidence source">
      <button aria-pressed={actual} onClick={() => select('recorded', 0)}>Recorded round</button>
      <button aria-pressed={!actual} onClick={() => select('scenario', 0)}>One-side fill rehearsal</button></div>
      <time>{day.format(receipt.reviewedAt)} UTC</time></div>
    <div className="fill-widgets">
      <section className="fill-widget" aria-label="Order timeline"><header><h2>Order timeline</h2><small>{events.length} events</small></header>
        <div className="fill-columns" aria-hidden="true"><span>Time (UTC)</span><span>Event</span><span>Side</span></div>
        <ol>{events.map((row, i) => <li key={row.orderId + row.at + row.label}><button className="fill-event" aria-pressed={index === i} onClick={() => select(mode, i)}>
          <time>{clock.format(row.at)}</time><span>{row.label}</span><small>{row.side === 'buy' ? 'Buy' : 'Sell'}</small>
        </button></li>)}</ol>
        <div className="fill-selection" aria-label="Order inspector"><span>Selected order</span><strong>{selected.side === 'buy' ? 'Buy' : 'Sell'} {lot} {spec.symbol} at ${price.format(selected.limit)}</strong>
          <p>{actual ? `$${(selected.limit * lot).toFixed(4)} notional · $${receipt.capUsd} cap` :
            `${contingency[index].position} lots held after this event`}</p></div>
      </section>
      <section className="fill-widget fill-book" aria-label="Recorded order book"><header><h2>Order book</h2><small>{clock.format(book.receivedAt)} UTC</small></header>
        <table><thead><tr><th>Side</th><th>Price · USD</th><th>Size · {spec.symbol}</th><th aria-label="Order limit" /></tr></thead>
          <tbody>{[...asks].reverse().map(level => depthRow(level, 'ask'))}
            <tr className="fill-spread"><th colSpan={2}>Bid-ask spread</th><td colSpan={2}>${price.format(spread)}</td></tr>
            {bids.map(level => depthRow(level, 'bid'))}</tbody></table>
        <p className="fill-book-age">Book age <b>{selected.at - book.receivedAt} ms</b> · {receipt.maxBookAgeMs / 1000}s cutoff</p>
      </section>
    </div>
    <footer className="fill-footer"><Link href="/workspace/execution">Compare immediate execution with TWAP ↗</Link><details><summary>Execution receipt</summary><dl>
      <dt>Selected client order ID</dt><dd>{selected.orderId}</dd>
      <dt>Book slot</dt><dd>{book.slot}</dd><dt>Market account</dt><dd>{spec.marketPubkey}</dd>
      <dt>Market and policy lock</dt><dd>{receipt.lockHash}</dd><dt>Ordered tape</dt><dd>{receipt.tapeHash}</dd>
      <dt>Rehearsal journal after restart</dt><dd>{receipt.journalHash}</dd>
    </dl></details><span>{actual ? 'Queue model · Displayed depth' : `Estimated venue fees $${(scenario.makerFee + scenario.closeFee).toFixed(6)} · excludes network fees`}</span></footer>
  </article>;
}
