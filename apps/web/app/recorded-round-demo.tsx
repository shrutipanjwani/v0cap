'use client';

import { useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { BookLevel, RecordedRound, SignalReading } from '@market-reps/arena-contract';
import { ReplayCurve } from './strategy-lab-chart';

type Decision = RecordedRound['events'][number];
type EventFilter = 'all' | 'skipped' | 'partial';
type BookView = 'signal' | 'arrival';

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const size = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const qty = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const price = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
const metric = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });
const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC' });
const exactClock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, timeZone: 'UTC' });
const percentage = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
const colors = ['#345b50', '#9c552f'];
const labels = { skipped: 'Skipped', filled: 'Filled', partial: 'Partial fill', unfilled: 'Unfilled', unpriced: 'No fresh book' };
const filters: { id: EventFilter; label: string }[] = [{ id: 'all', label: 'All' }, { id: 'skipped', label: 'Skips' }, { id: 'partial', label: 'Partial fills' }];

function decisionTime(event: Decision) {
  return event.trace.order?.fill.arrivalAt ?? event.trace.at;
}

function coinGeckoBlocked(event: Decision) {
  return event.outcome === 'skipped' && event.trace.signals.some(check => check.source.startsWith('CoinGecko') && !check.passed) &&
    event.trace.signals.filter(check => !check.source.startsWith('CoinGecko')).every(check => check.passed);
}

function reading(value: number, unit: SignalReading['unit']) {
  return unit === 'USD' ? money.format(value) : metric.format(value) + (unit === '%' ? '%' : ' bps');
}

function explain(event: Decision, round: RecordedRound) {
  const order = event.trace.order;
  if (order) {
    const side = order.side === 'buy' ? 'ask' : 'bid';
    if (event.outcome === 'partial') return `The order used all displayed ${side} liquidity within its ${price.format(order.fill.limitUsd)} ${round.instrument.quote} limit.`;
    if (event.outcome === 'unfilled') return `No displayed ${side} liquidity was available within the order limit.`;
    return `The recorded ${side} liquidity within the limit covered the full order.`;
  }
  if (coinGeckoBlocked(event)) return 'Phoenix momentum passed. The CoinGecko basis range exceeded the entry limit.';
  if (event.outcome === 'skipped') return 'The entry rule did not pass at this observation. No order was simulated.';
  return event.reason;
}

function ladderRows(levels: BookLevel[], side: 'bid' | 'ask', max: number, used: Map<number, number>) {
  return levels.map(([level, amount]) => {
    const consumed = used.get(level);
    return <tr key={level} className={`ladder-${side}`} data-used={consumed ? 'true' : undefined}>
      <td>{price.format(level)}</td>
      <td style={{ '--depth': `${amount / max * 100}%` } as CSSProperties}><span>{qty.format(amount)}</span></td>
      <td>{consumed ? qty.format(consumed) : '–'}</td>
    </tr>;
  });
}

function DecisionInspector({ event, round }: { event: Decision; round: RecordedRound }) {
  const [view, setView] = useState<BookView>(event.trace.order ? 'arrival' : 'signal');
  const { order, book: signalBook, signals, at } = event.trace;
  const book = view === 'arrival' && order ? order.book : signalBook;
  const bookAge = view === 'arrival' && order ? order.fill.bookAgeMs : 0;
  const { base, quote } = round.instrument;
  const asks = book.asks.slice(0, 6);
  const bids = book.bids.slice(0, 6);
  const max = Math.max(1, ...[...asks, ...bids].map(([, amount]) => amount));
  const used = new Map(view === 'arrival' ? order?.consumed : undefined);
  const spread = asks[0] && bids[0] ? (asks[0][0] - bids[0][0]) / ((asks[0][0] + bids[0][0]) / 2) * 10_000 : null;
  const variant = round.variants[event.variant];
  const fill = order?.fill;
  const coinGecko = round.context.status === 'available' && signals.some(check => check.source.startsWith('CoinGecko')) ? round.context : null;
  return <>
    <header className="decision-heading">
      <div><time dateTime={new Date(decisionTime(event)).toISOString()}>{exactClock.format(decisionTime(event))} UTC</time>
        <h3>{labels[event.outcome]}{order && <span> · {order.side === 'buy' ? 'Buy entry' : 'Sell exit'}</span>}</h3></div>
      <span className="decision-window">Window {event.window + 1}</span>
    </header>
    <p className="decision-reason">{explain(event, round)}</p>
    {fill && <dl className="decision-fill">
      <div><dt>Requested</dt><dd>{qty.format(fill.requestedSol)} <small>{base}</small></dd></div>
      <div><dt>Filled · {percentage.format(fill.filledSol / fill.requestedSol)}</dt><dd>{qty.format(fill.filledSol)} <small>{base}</small></dd></div>
      <div><dt>{order.side === 'sell' ? 'Exposure left' : 'Unfilled'}</dt><dd>{qty.format(Math.max(0, fill.requestedSol - fill.filledSol))} <small>{base}</small></dd></div>
    </dl>}
    <section className="signal-panel" aria-label="Entry signal readings">
      <div className="inspector-caption"><h4>Entry signals</h4><time dateTime={new Date(at).toISOString()}>{exactClock.format(at)} UTC</time></div>
      <table className="signal-table"><thead><tr><th scope="col">Rule</th><th scope="col">Observed</th><th scope="col">Required</th><th scope="col">Result</th></tr></thead>
        <tbody>{signals.map(check => <tr key={`${check.name}-${check.operator}-${check.threshold}`}>
          <th scope="row">{check.name}{check.source.startsWith('CoinGecko') && <small>CoinGecko</small>}</th>
          <td title={String(check.observed)}>{reading(check.observed, check.unit)}</td>
          <td>{check.operator === 'gte' ? '≥' : '≤'} {reading(check.threshold, check.unit)}</td>
          <td className={check.passed ? 'decision-pass' : 'decision-block'}>{check.passed ? 'Pass' : 'Block'}</td>
        </tr>)}</tbody>
      </table>
      {coinGecko && <p className="inspector-note">One shared CoinGecko snapshot · {exactClock.format(coinGecko.receivedAt)} UTC</p>}
    </section>
    <section className="book-panel" aria-label="Recorded order book">
      <div className="inspector-caption"><h4>{round.instrument.venue} order book</h4>
        {order && <div className="book-views" role="group" aria-label="Book timestamp">
          <button type="button" aria-pressed={view === 'signal'} onClick={() => setView('signal')}>Signal</button>
          <button type="button" aria-pressed={view === 'arrival'} onClick={() => setView('arrival')}>Arrival</button>
        </div>}
      </div>
      <p className="book-meta"><time dateTime={new Date(book.receivedAt).toISOString()}>{exactClock.format(book.receivedAt)} UTC</time>
        <span>Slot {book.slot}</span><span>{bookAge} ms old</span></p>
      <table className="book-ladder" aria-label={`${round.instrument.symbol} bid and ask depth`}>
        <thead><tr><th scope="col">Price · {quote}</th><th scope="col">Size · {base}</th><th scope="col">Used · {base}</th></tr></thead>
        <tbody aria-label="Asks">{ladderRows([...asks].reverse(), 'ask', max, order?.side === 'buy' ? used : new Map())}</tbody>
        <tbody><tr className="ladder-spread"><td colSpan={3}>Ask / Bid spread {spread !== null ? `· ${metric.format(spread)} bps` : ''}</td></tr></tbody>
        <tbody aria-label="Bids">{ladderRows(bids, 'bid', max, order?.side === 'sell' ? used : new Map())}</tbody>
      </table>
      {fill && view === 'arrival' && <p className="inspector-note">Limit {price.format(fill.limitUsd)} {quote} · Fee {money.format(fill.feeUsd)} · Order arrived {fill.arrivalAt - fill.decisionAt} ms after decision</p>}
    </section>
    <footer className="decision-foot"><span>{variant.name}</span><code title={event.ruleHash}>Rule {event.ruleHash.slice(0, 8)}</code></footer>
  </>;
}

export default function RecordedRoundDemo({ round }: { round: RecordedRound }) {
  const [selected, setSelected] = useState(() => round.events.find(coinGeckoBlocked) ?? round.events[0]);
  const [filter, setFilter] = useState<EventFilter>('all');
  const inspector = useRef<HTMLElement>(null);
  const events = round.events.filter(event => filter === 'all' || event.outcome === filter);

  function select(event: Decision, reveal: boolean) {
    setSelected(event);
    if (reveal && window.matchMedia('(max-width: 800px)').matches) {
      inspector.current?.focus({ preventScroll: true });
      inspector.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
  }

  return <section className="recorded-round" id="recorded-round" aria-labelledby="round-title">
    <header className="round-bar">
      <div><h2 id="round-title">{round.instrument.symbol}</h2><span>{round.instrument.venue} / Recorded round</span></div>
      <div className="round-meta"><span>{date.format(round.startedAt)} · {clock.format(round.startedAt)}–{clock.format(round.endedAt)} UTC</span>
        <span>{size.format(round.notionalUsd)} per entry</span></div>
    </header>
    <div className="round-desk">
      <div className="round-overview">
        <section className="round-compare" aria-label="Strategy comparison">
          <div className="compare-caption"><h3>Paper P&amp;L</h3><span>{round.comparableWindows} / {round.totalWindows} comparable windows</span></div>
          <table className="round-strategies">
            <thead><tr><th scope="col">Strategy</th><th scope="col">Net after fees</th><th scope="col">Drawdown</th><th scope="col">Closed</th></tr></thead>
            <tbody>{round.variants.map((variant, index) => <tr key={variant.name}>
              <th scope="row"><span className="series-key" style={{ backgroundColor: colors[index] }} />{variant.name}</th>
              <td className={!variant.fills ? 'round-quiet' : variant.netPnlUsd !== null && variant.netPnlUsd < 0 ? 'decision-block' : undefined}>
                {!variant.fills ? 'No trades' : variant.netPnlUsd === null ? 'Unscored' : money.format(variant.netPnlUsd)}</td>
              <td>{!variant.closed || variant.drawdownUsd === null ? '–' : money.format(variant.drawdownUsd)}</td>
              <td>{variant.closed}</td>
            </tr>)}</tbody>
          </table>
          <ReplayCurve series={round.variants.map((variant, index) => ({ reference: String(index), values: variant.cumulativeUsd,
            color: colors[index], dashed: !variant.fills }))} windows={round.totalWindows} visible={round.comparableWindows > 0}
            selected={String(selected.variant)} index={selected.window} label="Cumulative paper P&L on comparable windows" onIndex={index => {
              const event = round.events.find(item => item.window === index && item.variant === selected.variant) ?? round.events.find(item => item.window === index);
              if (event) {
                setFilter('all');
                select(event, false);
              }
            }} />
          <p className="round-note">Retrospective replay. P&amp;L covers comparable closed trades after modeled taker fees, before funding.</p>
        </section>
        <section className="decision-feed" aria-labelledby="feed-title">
          <div className="compare-caption"><h3 id="feed-title">Decisions</h3>
            <div className="event-filters" role="group" aria-label="Filter decisions">{filters.map(option =>
              <button key={option.id} type="button" aria-pressed={filter === option.id} onClick={() => {
                setFilter(option.id);
                if (option.id !== 'all' && selected.outcome !== option.id) {
                  const first = round.events.find(event => event.outcome === option.id);
                  if (first) select(first, false);
                }
              }}>{option.label}</button>)}</div></div>
          <ol className="decision-events">{events.map(event => <li key={event.id}>
            <button type="button" className="event-row" aria-pressed={selected.id === event.id} onClick={() => select(event, true)}>
              <time dateTime={new Date(decisionTime(event)).toISOString()}>{clock.format(decisionTime(event))}</time>
              <span>{round.variants[event.variant].name}{event.trace.order?.side === 'sell' && <small> Sell exit</small>}</span>
              <span className={`event-verdict event-${event.outcome}`}>{coinGeckoBlocked(event) ? 'CoinGecko skip' : labels[event.outcome]}</span>
            </button>
          </li>)}</ol>
        </section>
      </div>
      <section className="decision-inspector" ref={inspector} tabIndex={-1} aria-label="Decision inspector">
        <DecisionInspector key={selected.id} event={selected} round={round} />
      </section>
    </div>
    <footer className="round-footer"><span>Recorded depth · {round.bookMaxAgeMs / 1000}s book freshness cutoff</span>
      <code title={round.tapeId}>Tape {round.tapeId.slice(0, 8)}</code></footer>
  </section>;
}
