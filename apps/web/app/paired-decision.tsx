'use client';

import CoinGeckoSource from './coingecko-source';
import { useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { describeLabRule, labMetrics, remainingLabExposure } from '@market-reps/arena-contract';
import type { DecisionBook, LabCondition, PairedDecision as Evidence, PairedSide, RecordedRound, SignalReading, UnpricedDecisionOrder } from '@market-reps/arena-contract';
import './paired-decision.css';

const price = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
const amount = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, timeZone: 'UTC' });

function Timestamp({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{time.format(at)} UTC</time>;
}

function reading(value: number, unit: SignalReading['unit']) {
  return unit === 'USD' ? usd.format(value) : amount.format(value) + (unit === '%' ? '%' : ' bps');
}

function threshold(operator: SignalReading['operator'], value: number, unit: SignalReading['unit']) {
  return `${operator === 'gte' ? '≥' : '≤'} ${reading(value, unit)}`;
}

function conditionText(rule: LabCondition) {
  const metric = labMetrics[rule.metric];
  return `${metric.name}${rule.lookbackMs ? ` (${rule.lookbackMs / 1000}s)` : ''} ${threshold(rule.operator, rule.threshold, metric.unit)}`;
}

function signalColumn(check: SignalReading | undefined) {
  if (!check) return <span aria-label="Rule not applied">–</span>;
  return <><strong>{reading(check.observed, check.unit)}</strong><small>
    {threshold(check.operator, check.threshold, check.unit)} · <span className={check.passed ? 'pair-pass' : 'pair-block'}>{check.passed ? 'Pass' : 'Block'}</span>
  </small></>;
}

const orderName = (side: 'buy' | 'sell') => side === 'buy' ? 'Entry' : 'Exit';
const capLabel = (side: 'buy' | 'sell', limit: number) =>
  (side === 'buy' ? 'Max buy ' : 'Min sell ') + '$' + price.format(limit);
const unavailableBook: Record<UnpricedDecisionOrder['reason'], string> = {
  'outside-tape': 'This tick was outside the recorded book tape.',
  'book-gap': 'The Phoenix book feed was in a recorded gap.',
  'stale-book': 'The latest recorded Phoenix book exceeded the freshness cutoff.',
  'no-book': 'No Phoenix book had arrived by this tick.',
  'missing-midpoint': 'The book had no two-sided midpoint to price the order.',
};

function FillNotes({ side, base }: { side: PairedSide; base: string }) {
  return <ul className="pair-orders" aria-label="Order execution">
    {side.orders.map(({ side: direction, fill, book }) => {
      const left = Math.max(0, fill.requestedSol - fill.filledSol);
      const opposing = direction === 'buy' ? book.asks : book.bids;
      const firstPrice = opposing[0]?.[0];
      const atLimit = opposing[0] && (direction === 'buy' ? firstPrice <= fill.limitUsd : firstPrice >= fill.limitUsd);
      const reason = !left ? 'Filled within the cap.'
        : !opposing.length ? 'The arrival book had no levels on the other side.'
        : !atLimit ? `${direction === 'buy' ? 'Best ask' : 'Best bid'} $${price.format(firstPrice)} was outside the cap.`
        : `Displayed depth within the cap ran out with ${amount.format(left)} ${base} unfilled.`;
      return <li key={direction}><strong>{orderName(direction)}</strong> · {capLabel(direction, fill.limitUsd)}<br />
        {amount.format(fill.filledSol)} / {amount.format(fill.requestedSol)} {base} filled · {fill.bookAgeMs} ms book age
        <small className={left ? 'pair-block' : undefined}>{reason}</small>
      </li>;
    })}
    {side.unpricedOrders?.map(order => <li key={order.side}>
      <strong>{orderName(order.side)}</strong> · {order.limitUsd === null ? 'Cap unavailable' : capLabel(order.side, order.limitUsd)}<br />
      {amount.format(order.requestedBase)} {base} unfilled · {order.stage === 'pricing' ? 'Could not price order' : 'No usable book at arrival'}
      <small className="pair-block">{unavailableBook[order.reason]}</small>
    </li>)}
  </ul>;
}

function Side({ side, version, base }: { side: PairedSide; version: string; base: string }) {
  const { decision, variant } = side;
  const signalPass = side.decisionSignal
    ? side.decisionSignal.readings.every(check => check.passed)
    : side.signalPass;
  const entry = decision.entry;
  const leftover = remainingLabExposure(decision);
  return <article className="pair-side">
    <h4><code>{version}</code>{variant.name}</h4>
    <p className={signalPass ? 'pair-pass' : signalPass === false ? 'pair-block' : undefined}>
      {signalPass === null ? 'Signal unavailable' : signalPass ? 'Entry signal passed' : 'Entry signal blocked'}</p>
    {entry && <dl><div><dt>Exposure left</dt><dd className={leftover > 0 ? 'pair-block' : undefined}>{amount.format(leftover)} {base}</dd></div></dl>}
    <p>{decision.reason}</p>
    {(side.orders.length > 0 || !!side.unpricedOrders?.length) && <FillNotes side={side} base={base} />}
  </article>;
}

function SharedBook({ pair, instrument }: { pair: Evidence; instrument: RecordedRound['instrument'] }) {
  const frames = pair.sides.flatMap((side, index) => [
    ...side.orders.map(order => ({
      label: `v${index} ${orderName(order.side).toLowerCase()} arrival`,
      value: `${index}-${order.side}`, book: order.book, at: order.fill.arrivalAt, age: order.fill.bookAgeMs,
      side: order.side, limit: order.fill.limitUsd, leftover: order.fill.requestedSol > order.fill.filledSol,
      unavailable: undefined, stage: 'arrival' as const,
    })),
    ...(side.unpricedOrders ?? []).map(order => ({
      label: `v${index} ${orderName(order.side).toLowerCase()} ${order.stage === 'pricing' ? 'pricing' : 'arrival'} · unfilled`,
      value: `${index}-${order.side}`, book: order.lastBook?.frame, at: order.at, age: order.lastBook?.ageMs,
      side: order.side, limit: order.limitUsd, leftover: true, unavailable: order.reason, stage: order.stage,
    })),
  ]);
  const [selected, setSelected] = useState(() => pair.bookMaxAgeMs
    ? (frames.find(item => item.side === 'sell' && item.leftover) ?? frames.find(item => item.leftover) ?? frames[0])?.value ?? 'signal'
    : 'signal');
  const frame = frames.find(item => item.value === selected);
  const book = frame ? frame.book : pair.book;
  const matchingOrders = pair.sides.map(side => frame && !frame.unavailable && side.orders.find(order =>
    order.side === frame.side && order.book.sequence === book?.sequence && order.fill.arrivalAt === frame.at));
  const allocations = matchingOrders.map(order => new Map(order ? order.consumed : undefined));
  const allocationSide = matchingOrders.map(order => order ? order.side : undefined);
  const outsideCap = (level: number, side: 'buy' | 'sell') => frame && frame.side === side && frame.limit !== null &&
    (side === 'buy' ? level > frame.limit : level < frame.limit);
  const visibleLevels = (levels: DecisionBook['asks'], side: 'buy' | 'sell') => levels.slice(0, Math.max(5,
    levels.findLastIndex(([level]) => allocations.some((used, index) => allocationSide[index] === side && used.has(level))) + 1,
    levels.findIndex(([level]) => outsideCap(level, side)) + 1));
  const asks = visibleLevels(book?.asks ?? [], 'buy');
  const bids = visibleLevels(book?.bids ?? [], 'sell');
  const max = Math.max(1, ...[...asks, ...bids].map(([, quantity]) => quantity));
  const rows = (levels: typeof asks, side: 'ask' | 'bid') => levels.map(([level, quantity]) => {
    const quantities = allocations.map((used, index) => allocationSide[index] === (side === 'ask' ? 'buy' : 'sell') ? used.get(level) : undefined);
    const excluded = outsideCap(level, side === 'ask' ? 'buy' : 'sell');
    return <tr key={level} className={`pair-${side}`}>
      <td>{price.format(level)}{excluded && <small className="pair-cap-band">Outside cap</small>}</td>
      <td style={{ '--pair-depth': `${quantity / max * 100}%` } as CSSProperties}>{amount.format(quantity)}</td>
      {frame && !frame.unavailable && quantities.map((used, index) => <td key={index}>{used !== undefined ? amount.format(used) : '–'}</td>)}
    </tr>;
  });
  return <section className="pair-book" aria-label="Shared order book">
    <div className="pair-line"><h4>{instrument.venue} order book</h4>
      {frames.length > 0 && <select aria-label="Order book snapshot" value={selected} onChange={event => setSelected(event.target.value)}>
        <option value="signal">Shared signal tick</option>
        {frames.map(item => <option value={item.value} key={item.value}>{item.label}</option>)}
      </select>}
    </div>
    {frame && <p className="pair-note">{frame.stage === 'pricing' ? 'Scheduled pricing tick' : 'Modeled arrival'} <Timestamp at={frame.at} />
      {frame.limit !== null && ` · ${capLabel(frame.side, frame.limit)}`}
      {frame.age !== undefined && ` · Book age ${frame.age} ms`}
      {pair.bookMaxAgeMs && ` / ${pair.bookMaxAgeMs / 1000}s cutoff`}</p>}
    {frame?.unavailable && <p className="pair-note pair-block">{unavailableBook[frame.unavailable]} {book && 'Last recorded book shown for context.'}</p>}
    {book ? <><p className="pair-note">Book received <Timestamp at={book.receivedAt} /> · Slot {book.slot}</p>
    <table aria-label={`${instrument.symbol} depth`}>
      <thead><tr><th scope="col">Price · {instrument.quote}</th><th scope="col">Size · {instrument.base}</th>
        {frame && !frame.unavailable && <><th scope="col">v0 used</th><th scope="col">v1 used</th></>}
      </tr></thead>
      <tbody aria-label="Asks">{rows([...asks].reverse(), 'ask')}</tbody>
      <tbody><tr className="pair-spread"><td colSpan={frame && !frame.unavailable ? 4 : 2}>Ask / bid</td></tr></tbody>
      <tbody aria-label="Bids">{rows(bids, 'bid')}</tbody>
    </table></> : !frame?.unavailable && <p className="pair-note">No shared book met the replay’s data requirements in this window.</p>}
  </section>;
}

export default function PairedDecision({ pair, instrument, notionalUsd, context, action }: {
  pair: Evidence;
  instrument: RecordedRound['instrument'];
  notionalUsd: number;
  context?: RecordedRound['context'];
  action?: ReactNode;
}) {
  const [left, right] = pair.sides;
  const leftBase = describeLabRule({ ...left.variant.draft, conditions: undefined });
  const rightBase = describeLabRule({ ...right.variant.draft, conditions: undefined });
  const before = (left.variant.draft.conditions ?? []).map(conditionText);
  const after = (right.variant.draft.conditions ?? []).map(conditionText);
  const removed = before.filter(rule => !after.includes(rule));
  const added = after.filter(rule => !before.includes(rule));
  const keys = (check: SignalReading) => `${check.source}:${check.name}:${check.operator}`;
  const leftReadings = left.decisionSignal?.readings ?? left.signals;
  const rightReadings = right.decisionSignal?.readings ?? right.signals;
  const leftSignals = new Map(leftReadings.map(check => [keys(check), check]));
  const rightSignals = new Map(rightReadings.map(check => [keys(check), check]));
  const signals = [...new Set([...leftSignals.keys(), ...rightSignals.keys()])];
  return <section className="paired-decision" aria-label="Paired decision">
    <div className="pair-line"><h3>Paired decision</h3>{pair.at !== null && <Timestamp at={pair.at} />}</div>
    <p className="pair-note">{instrument.symbol} · {usd.format(notionalUsd)} per paper entry
      {pair.capBps !== undefined && ` · ${pair.capBps} bps price cap`}
      {pair.bookMaxAgeMs && ` · ${pair.bookMaxAgeMs / 1000}s book cutoff`}</p>
    <div className="pair-sides"><Side side={left} version="v0" base={instrument.base} /><Side side={right} version="v1" base={instrument.base} /></div>
    <section className="pair-rules" aria-label="Rule diff">
      <h4>Rule diff</h4>
      {leftBase === rightBase ? <p>{leftBase}</p> : <><p><code>v0</code> {leftBase}</p><p><code>v1</code> {rightBase}</p></>}
      {removed.map(rule => <p className="pair-block" key={rule}><code>−</code> {rule}</p>)}
      {added.map(rule => <p className="pair-pass" key={rule}><code>+</code> {rule}</p>)}
      {signals.length > 0 && <table aria-label="Signal versus threshold">
        <thead><tr><th scope="col">Signal vs threshold</th>
          <th scope="col">v0 {left.decisionSignal && <small><Timestamp at={left.decisionSignal.at} /></small>}</th>
          <th scope="col">v1 {right.decisionSignal && <small><Timestamp at={right.decisionSignal.at} /></small>}</th>
        </tr></thead>
        <tbody>{signals.map(key => {
          const a = leftSignals.get(key);
          const b = rightSignals.get(key);
          return <tr key={key}><th scope="row">{(a ?? b)?.name}</th><td>{signalColumn(a)}</td><td>{signalColumn(b)}</td></tr>;
        })}</tbody>
      </table>}
      {pair.sides.map(side => {
        const range = side.decisionSignal?.range;
        return range && <p className="pair-note" key={side.variant.draft.variantId ?? side.variant.draft.kind}>{side.variant.name} · Prior 8s high {range.highUsd ?? 'unavailable'} USD · Current midpoint {range.midpointUsd ?? 'unavailable'} USD · Range ends before <Timestamp at={range.until} /></p>;
      })}
      {context?.status === 'available' && [...leftReadings, ...rightReadings].some(reading => reading.source.startsWith('CoinGecko')) &&
        <p className="pair-note"><CoinGeckoSource /> snapshot <Timestamp at={context.receivedAt} /></p>}
    </section>
    <SharedBook key={pair.windowStartAt + ':' + left.variant.name + ':' + right.variant.name} pair={pair} instrument={instrument} />
    {action && <footer className="pair-action">{action}</footer>}
  </section>;
}
