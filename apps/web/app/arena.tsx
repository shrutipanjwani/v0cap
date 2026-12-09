'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { OrderReviewRequest, OrderVariant } from '@market-reps/arena-contract';
import MarketChart from './market-chart';
import ExecutionReplay from './execution-replay';
import OrderReviewDialog from './order-review-dialog';
import { getObservation, runComparison, type Decision, type Mode, type Observation, type Setup, type Verdict } from './arena-api';

const defaults: Setup = { notional: 5000, capBps: 3, confirmationBps: 10 };
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const precise = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 3, maximumFractionDigits: 4 });
const quantity = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const utcDisplay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC' });
const bps = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(1)} bps`;
const samplePrompt = 'Check a $5,000 SOL perp entry against the recorded market. Explain what would fill and what would make it wait.';

async function loadComparison(mode: Mode, setup: Setup, signal?: AbortSignal) {
  const observation = await getObservation(mode, signal);
  const decision = await runComparison(observation.id, setup, signal);
  return { observation, decision, appliedSetup: setup, mode };
}

type Comparison = Awaited<ReturnType<typeof loadComparison>>;

function verdictReason(verdict: Verdict, result: Decision, setup: Setup) {
  switch (verdict) {
    case 'eligible': return `The book could cover ${quantity.format(result.requested)} SOL at an estimated average of ${precise.format(result.averagePrice ?? 0)}.`;
    case 'depth': return `Only ${quantity.format(result.quantity)} of ${quantity.format(result.requested)} SOL was visible within the ${precise.format(result.limitPrice)} price cap.`;
    case 'spot': return `Spot moved ${bps(result.spotBps)} across the last closed minute. This version needs ${bps(setup.confirmationBps)} to enter.`;
    case 'stale': return 'This version needs two recent, consecutive closed spot candles before it can enter.';
  }
}

function Outcome({ title, verdict, reason, challenger, onReview }: { title: string; verdict?: Verdict; reason?: string; challenger?: boolean; onReview?: () => void }) {
  const status = verdict && (verdict === 'eligible' ? 'eligible' : 'wait');
  const variant = challenger ? 'challenger' : 'baseline';
  return (
    <article className={`card outcome${challenger ? ' challenger' : ''}`}>
      <div className="outcome-top">
        <h3>{title}</h3>
        <span id={`${variant}-state`} className="state" data-state={status}>{status === 'eligible' ? 'Eligible' : status === 'wait' ? 'Wait' : '-'}</span>
      </div>
      <p id={`${variant}-reason`}>{reason ?? 'Waiting for the observation.'}</p>
      {status === 'eligible' && onReview && <button className="review-link" type="button" onClick={onReview}>Review order <span aria-hidden="true">↗</span></button>}
    </article>
  );
}

function Evidence({ comparison }: { comparison: Comparison | null }) {
  const { observation, decision } = comparison ?? {};
  const book = observation?.book;
  const bestBid = book?.bids?.[0]?.[0];
  const bestAsk = book?.asks[0]?.[0];
  const previous = observation?.spot.bars.at(-2);
  const latest = observation?.spot.bars.at(-1);
  return (
    <details className="evidence" id="evidence">
      <summary>See the market evidence <span aria-hidden="true">+</span></summary>
      <dl className="evidence-grid">
        <div>
          <dt>Phoenix book</dt>
          <dd id="book-data">{book ? <>
            {bestBid !== undefined && bestAsk !== undefined ? `${precise.format(bestBid)} bid · ${precise.format(bestAsk)} ask` : 'Ask-only recording'}
            <br />Slot {book.slot}
          </> : '-'}</dd>
        </div>
        <div><dt>Buy depth at price cap</dt><dd id="depth-data">{decision ? `${quantity.format(decision.quantity)} SOL across ${decision.levelCount} levels up to ${precise.format(decision.limitPrice)}` : '-'}</dd></div>
        <div><dt>Spot close to close</dt><dd id="spot-data">{previous && latest ? `${precise.format(previous.close)} → ${precise.format(latest.close)} · ${observation?.spot.name}` : '-'}</dd></div>
      </dl>
      {observation && decision && (
        <div className="evidence-links">
          <a href={`/api/observations/${encodeURIComponent(decision.evidenceId)}`} target="_blank" rel="noreferrer">Saved observation ↗</a>
          <a href={observation.book.source} target="_blank" rel="noreferrer">Phoenix order book endpoint ↗</a>
          <a href={observation.spot.source} target="_blank" rel="noreferrer">SOL/USDC pool ↗</a>
          <span>Evaluator {decision.evaluator}</span>
        </div>
      )}
    </details>
  );
}

function TradeReceipt({ comparison }: { comparison: Comparison | null }) {
  const { decision, appliedSetup, observation, mode } = comparison ?? {};
  return (
    <div className="receipt-stage">
      <div className="receipt-sheet" aria-label="Paper trade receipt">
        <div className="receipt-top"><span>Trade receipt</span><span>{mode === 'live' ? 'Fresh snapshot' : 'Recorded sample'}</span></div>
        <div className="receipt-market"><strong>SOL-PERP</strong><span>Phoenix / Solana</span></div>
        <div className="receipt-notional"><span>Target size</span><strong>{appliedSetup ? dollars.format(appliedSetup.notional).replace(/\.00$/, '') : '…'}</strong></div>
        <dl className="receipt-results">
          <div><dt>Immediate entry</dt><dd>{decision ? decision.baseline === 'eligible' ? 'Eligible' : 'Wait' : '…'}</dd></div>
          <div><dt>Spot confirmation</dt><dd>{decision ? decision.challenger === 'eligible' ? 'Eligible' : 'Wait' : '…'}</dd></div>
        </dl>
        <p className="receipt-note">{decision && appliedSetup && decision.challenger === 'spot'
          ? `Spot moved ${bps(decision.spotBps)}. Your rule asks for ${bps(appliedSetup.confirmationBps)}.`
          : observation ? `Phoenix book slot ${observation.book.slot.toLocaleString('en-US')}` : 'Loading market evidence…'}</p>
      </div>
    </div>
  );
}

function AgentPrompt() {
  const [status, setStatus] = useState('');

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(`Read ${window.location.origin}/ai.txt\n${samplePrompt}`);
      setStatus('Prompt copied.');
    } catch {
      setStatus('Clipboard unavailable. Open the agent guide to copy the instructions.');
    }
  }

  return (
    <section id="agent" className="agent-band" aria-labelledby="agent-heading">
      <div>
        <h2 id="agent-heading">Paper API for agents.</h2>
        <p>Run this check from an agent using public market data.</p>
      </div>
      <div className="agent-action">
        <div className="agent-prompt"><code>{samplePrompt}</code><button type="button" onClick={copyPrompt}>Copy prompt <span aria-hidden="true">↗</span></button></div>
        <div className="agent-links"><a href="/ai.txt" target="_blank" rel="noreferrer">Read the agent guide ↗</a><span role="status">{status}</span></div>
      </div>
    </section>
  );
}

const fields: ReadonlyArray<Omit<EditorFieldProps, 'value' | 'disabled' | 'onChange'> & { key: keyof Setup }> = [
  { key: 'notional', id: 'size', label: 'Target notional', unit: 'USDC', min: 10, max: 1000000, step: 1 },
  { key: 'capBps', id: 'cap', label: 'Price cap above midpoint', unit: 'bps', min: 0, max: 100, step: 0.1 },
  { key: 'confirmationBps', id: 'confirmation', label: 'Minimum spot move', note: 'CoinGecko SOL/USDC', unit: 'bps', min: 0, max: 100, step: 0.1 },
];

export default function Arena() {
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [selectedOrder, setSelectedOrder] = useState<OrderReviewRequest>();
  const [inputs, setInputs] = useState({
    notional: String(defaults.notional), capBps: String(defaults.capBps), confirmationBps: String(defaults.confirmationBps),
  });
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('Loading the recorded market…');
  const { observation, decision, appliedSetup, mode = 'replay' } = comparison ?? {};
  const setup = { notional: Number(inputs.notional), capBps: Number(inputs.capBps), confirmationBps: Number(inputs.confirmationBps) };
  const changed = appliedSetup && fields.some(field => inputs[field.key] === '' || setup[field.key] !== appliedSetup[field.key]);

  useEffect(() => {
    const controller = new AbortController();
    loadComparison('replay', defaults, controller.signal).then(result => {
      setComparison(result);
      setMessage('');
    }).catch(() => {
      if (!controller.signal.aborted) setMessage('The recorded snapshot could not load. Try again.');
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, []);

  async function selectMode(nextMode: Mode) {
    if (busy) return;
    setBusy(true);
    setMessage(nextMode === 'live' ? 'Checking Phoenix and CoinGecko…' : 'Loading the recorded market…');
    try {
      setComparison(await loadComparison(nextMode, appliedSetup ?? defaults));
      setMessage('');
    } catch (error) {
      const unavailable = nextMode === 'live' ? 'Live data is unavailable.' : 'The recorded snapshot could not load.';
      const detail = error instanceof Error ? error.message : unavailable;
      setMessage(comparison ? `${detail} Still showing the previous observation.` : detail);
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!comparison || busy) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await runComparison(comparison.observation.id, setup);
      setComparison({ ...comparison, decision: result, appliedSetup: setup });
      requestAnimationFrame(() => {
        resultHeading.current?.focus({ preventScroll: true });
        resultHeading.current?.scrollIntoView({ block: 'start' });
      });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The comparison failed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  function openReview(variant: OrderVariant) {
    if (observation && appliedSetup && !changed && !busy) setSelectedOrder({ observationId: observation.id, setup: appliedSetup, variant });
  }

  const canReview = Boolean(observation && appliedSetup && !changed && !busy);

  return (
    <>
      <header className="header" id="top">
        <div className="shell header-content">
          <a className="brand" href="#top"><span className="brand-mark" aria-hidden="true"><i /><i /></span>Market Reps</a>
          <nav aria-label="Workspace"><a className="nav-action" href="#arena">Open Arena <span aria-hidden="true">↗</span></a></nav>
        </div>
      </header>
      <main className="shell">
        <section className="intro" aria-labelledby="headline">
          <div className="hero-copy">
            <h1 id="headline">See what your setup <em>would do.</em></h1>
            <p>Try one SOL perp entry on Phoenix. See what the order book could fill and why the same entry might wait for stronger spot activity.</p>
            <div className="hero-actions">
              <a className="hero-cta" href="#arena">Try the example <span aria-hidden="true">↗</span></a>
              <a className="hero-replay-link" href="#execution-replay">Compare execution <span aria-hidden="true">↓</span></a>
            </div>
          </div>
          <TradeReceipt comparison={comparison} />
        </section>
        <section id="arena" aria-labelledby="arena-heading">
          <div className="arena-heading">
            <div><h2 id="arena-heading">{mode === 'replay' ? 'Your first market rep' : 'Check the live market'}</h2><p>Same size and order book. Only one setup requires spot confirmation.</p></div>
            <div className="mode-control" aria-label="Market data mode">
              <button id="replay" type="button" disabled={busy} aria-pressed={mode === 'replay'} onClick={() => selectMode('replay')}>Recorded example</button>
              <button id="live" type="button" disabled={busy} aria-pressed={mode === 'live'} onClick={() => selectMode('live')}>Check live</button>
            </div>
          </div>
          <p id="fetch-status" className="fetch-status" role="status">{message}</p>
          <div className="results" aria-labelledby="results-heading">
            <div className="section-heading"><h2 id="results-heading" ref={resultHeading} tabIndex={-1}>The result</h2>
              <span id="comparison-status" role="status">{changed ? 'Inputs changed · run again' : 'Paper estimate'}</span>
            </div>
            <div className="outcomes" aria-live="polite">
              <Outcome title="Enter immediately" verdict={decision?.baseline} reason={decision && appliedSetup ? verdictReason(decision.baseline, decision, appliedSetup) : undefined} onReview={canReview ? () => openReview('baseline') : undefined} />
              <Outcome title="Require spot confirmation" verdict={decision?.challenger} reason={decision && appliedSetup ? verdictReason(decision.challenger, decision, appliedSetup) : undefined} onReview={canReview ? () => openReview('challenger') : undefined} challenger />
            </div>
            <Evidence comparison={comparison} />
            <p className="footnote">Estimates use visible depth before fees, funding, and latency. Paper checks place no orders.</p>
          </div>
          <details className="setup-details">
          <summary>Change the size or rule <span aria-hidden="true">+</span></summary>
          <div className="workspace">
          <article className="card market">
            <div className="market-top">
              <div className="instrument"><span className="instrument-icon" aria-hidden="true"><i /><i /><i /></span><div><h2>SOL-PERP</h2><p>Phoenix · Solana</p></div></div>
              <div className="quote"><strong id="mid">{observation ? dollars.format(observation.book.mid) : '-'}</strong><span>Book midpoint</span></div>
            </div>
            <MarketChart bars={observation?.perp.bars} />
            <div className="source-row"><span><i className="dot" /> Phoenix · 1m closes</span>
              <time id="capture-time" dateTime={observation ? new Date(observation.capturedAt).toISOString() : undefined}>
                {observation ? `${utcDisplay.format(observation.capturedAt)} UTC` : '-'}
              </time>
            </div>
          </article>

          <form className="card setup" id="setup" onSubmit={submit}>
            <h2>Your setup</h2>
            <p>Both long entries use the same size and price cap.</p>
            <div className="fields">
              {fields.map(({ key, ...field }) => (
                <EditorField key={key} {...field} value={inputs[key]} disabled={busy}
                  onChange={value => setInputs(current => ({ ...current, [key]: value }))} />
              ))}
            </div>
            <button id="compare" className="primary" disabled={!observation || busy}>Run comparison <span aria-hidden="true">↗</span></button>
          </form>
          </div>
          </details>
        </section>
        <ExecutionReplay />
        <AgentPrompt />
      </main>
      {selectedOrder && <OrderReviewDialog input={selectedOrder} onClose={() => setSelectedOrder(undefined)} />}
    </>
  );
}

type EditorFieldProps = {
  id: string; label: string; note?: string; unit: string; min: number; max: number; step: number;
  value: string; disabled: boolean; onChange: (value: string) => void;
};

function EditorField({ id, label, note, unit, min, max, step, value, disabled, onChange }: EditorFieldProps) {
  return (
    <>
      <label htmlFor={id}>{label}{note && <small>{note}</small>}</label>
      <div className="field">
        <input id={id} type="number" required min={min} max={max} step={step} value={value} disabled={disabled} onChange={event => onChange(event.target.value)} />
        <span>{unit}</span>
      </div>
    </>
  );
}
