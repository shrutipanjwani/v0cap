'use client';

import { useEffect, useState } from 'react';
import { requestArena } from './arena-api';
import type { SignalTrace } from '@market-reps/arena-contract';

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 8 });
const value = (n: number | null) => n === null ? 'Unavailable' : number.format(n);
const signalNumber = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const signalValue = (n: number | null) => n === null ? 'Unavailable' : signalNumber.format(n);
const time = (at: number) => new Date(at).toISOString().slice(11, 23);

export default function DecisionTraceViewer({ path, token, anchor, sequence }: { path: string; token: string; anchor?: number; sequence?: number }) {
  const [opened, setOpened] = useState(sequence !== undefined);
  const [trace, setTrace] = useState<SignalTrace>();
  const [index, setIndex] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    async function load() {
      const evidence = await requestArena<SignalTrace>(path, { signal: controller.signal, headers: { Authorization: 'Bearer ' + token } });
      if (controller.signal.aborted) return;
      const cursor = sequence === undefined ? sessionStorage.getItem(path) : String(sequence);
      let initial = cursor === null ? -1 : evidence.frames.findIndex(row => row.sequence === Number(cursor));
      if (sequence !== undefined && initial < 0) throw new Error('This event is absent from the verified window.');
      if (initial < 0) initial = evidence.frames.findIndex(row => row.sampledAt === anchor);
      if (initial < 0) initial = evidence.frames.findIndex(row => row.intent);
      setTrace(evidence);
      setIndex(Math.max(0, initial));
    }
    load().catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [opened, path, token, anchor, sequence]);
  function move(to: number) {
    if (!trace?.frames[to]) return;
    setIndex(to);
    const next = String(trace.frames[to].sequence);
    sessionStorage.setItem(path, next);
    if (sequence !== undefined) {
      const url = new URL(window.location.href);
      url.searchParams.set('event', next);
      window.history.replaceState(null, '', url);
    }
  }
  const frame = trace?.frames[index];
  const book = frame?.bookSequence != null && trace ? trace.books[frame.bookSequence] : undefined;
  const [resource, query] = path.split('?');
  const parts = resource.split('/');
  const params = new URLSearchParams(query);
  if (trace && frame) {
    params.set('thesis', parts[3]);
    params.set('round', parts[5]);
    params.set('market', trace.market);
    params.set('event', String(frame.sequence));
  }
  return <section className="trace-inspector" aria-label="Paper decision trace">
    <button type="button" className="button" aria-expanded={opened} onClick={() => {
      setOpened(!opened); setError(''); setTrace(undefined);
    }}>{opened ? 'Close trace' : 'Trace this decision'}</button>
    {opened && (error ? <p role="alert">{error}</p> : !trace ? <p role="status">Verifying the saved tape and ledger…</p> :
      !frame ? <p>No recorded events in this window.</p> : <>
        <div className="trace-toolbar">
          <button type="button" className="button" disabled={index === 0} onClick={() => move(index - 1)}>Previous event</button>
          <strong>Event {frame.sequence} · {frame.kind === 'book / book' ? 'Book update' : frame.kind}</strong>
          <button type="button" className="button" disabled={index + 1 === trace.frames.length} onClick={() => move(index + 1)}>Next event</button>
        </div>
        <p>Received {time(frame.receivedAt)} UTC · {frame.sampledAt === null ? 'No strategy sample' : 'Sampled ' + time(frame.sampledAt) + ' UTC'}</p>
        <div className="trace-columns">
          <div><h4>Phoenix book</h4>{book ? <>
            <p>Slot {book.slot} · Received {time(book.receivedAt)} UTC</p>
            <table><thead><tr><th>Bid size</th><th>Bid</th><th>Ask</th><th>Ask size</th></tr></thead>
              <tbody>{Array.from({ length: Math.min(5, Math.max(book.bids.length, book.asks.length)) }, (_, i) =>
                <tr key={i}><td>{value(book.bids[i]?.[1] ?? null)}</td><td>{value(book.bids[i]?.[0] ?? null)}</td>
                <td>{value(book.asks[i]?.[0] ?? null)}</td><td>{value(book.asks[i]?.[1] ?? null)}</td></tr>)}</tbody></table>
          </> : <p>Book unavailable at this event.</p>}</div>
          <div><h4>Frozen signals</h4>
            {frame.range && <p>Prior 8s high {frame.range.highUsd === null ? 'unavailable' : '$' + value(frame.range.highUsd)} · Current midpoint {frame.range.midpointUsd === null ? 'unavailable' : '$' + value(frame.range.midpointUsd)}
              <br />Range from {time(frame.range.from)} up to, excluding, {time(frame.range.until)} UTC</p>}
            <table><thead><tr><th>Signal</th><th>Before</th><th>After</th><th>Rule</th></tr></thead>
            <tbody>{trace.rules.map((rule, i) => <tr key={i}><th>{rule.name} ({rule.unit})</th>
              <td>{signalValue(frame.before[i])}</td><td>{signalValue(frame.after[i])}</td><td>{rule.operator === 'gte' ? '≥' : '≤'} {rule.threshold}</td></tr>)}</tbody></table>
            <p>{frame.sampledAt === null ? 'Last sampled values' : frame.passed === null ? 'Missing signal input' : frame.passed ? 'Thresholds met' : 'Thresholds missed'}</p>
          </div>
        </div>
        <p><strong>{frame.action ?? 'No entry intent'}</strong>{frame.intent && <> · Order #{frame.intent.orderId} · Arrival {time(frame.intent.arrivalAt)} UTC
          {frame.intent.terms && <> · {number.format(Number(frame.intent.terms.requestedBaseLots) / Number(trace.baseLotsPerUnit))} {trace.baseSymbol} · Limit ${number.format(Number(frame.intent.terms.limitPriceQuoteLotsPerUnit) / Number(trace.quoteLotsPerUsd))}</>}</>}</p>
        {trace.scheduledExits.length > 0 && <details><summary>Scheduled exit intents in this window ({trace.scheduledExits.length})</summary>
          {trace.scheduledExits.map(order => <p key={order.orderId}>Order #{order.orderId} · Timer {time(order.decisionAt)} UTC · Arrival {time(order.arrivalAt)} UTC</p>)}</details>}
        {sequence === undefined && <p><a href={'/workspace/trace?' + params}>Open this event</a></p>}
        <small>Rule {trace.ruleFingerprint.slice(0, 12)} · Ledger {trace.ledgerId.slice(0, 12)} · Tape {trace.tapeId.slice(0, 12)}</small>
      </>)}
  </section>;
}
