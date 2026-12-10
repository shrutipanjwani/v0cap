'use client';

import { useEffect, useState, type FormEvent } from 'react';
import type { ExecutionReplayReport, ReplayOrder, ReplayPolicy } from '@market-reps/arena-contract';
import { executionReplayUrl, getExecutionReplay } from './arena-api';

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const price = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
const accounting = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const size = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const elapsed = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const seconds = (ms: number) => `${elapsed.format(ms / 1_000)}s`;

const policyTitle = { immediate: 'Immediate order', sliced: 'Timed slices' };
const resultLabel: Record<ReplayPolicy['status'], string> = {
  filled: 'Filled', partial: 'Partial fill', unfilled: 'Unfilled', 'incomplete-evidence': 'Incomplete evidence',
};
const orderLabel: Record<ReplayOrder['status'], string> = {
  filled: 'Filled', partial: 'Partial fill', 'no-depth': 'No depth', 'book-gap': 'Book gap', 'stale-book': 'Stale book', 'outside-tape': 'Outside recording',
};

function outcomeReason(order: ReplayOrder, maxBookAgeMs: number) {
  switch (order.status) {
    case 'filled': return 'The book showed enough unused liquidity inside the price cap.';
    case 'partial': return 'Only part of the requested size was available inside the price cap.';
    case 'no-depth': return 'No unused liquidity remained inside the price cap.';
    case 'book-gap': return 'The scheduled order fell in an interval with missing Phoenix book updates.';
    case 'stale-book': return `The latest Phoenix book at order arrival was older than the ${seconds(maxBookAgeMs)} freshness limit.`;
    case 'outside-tape': return 'The scheduled order arrived after the recording ended.';
  }
}

function ReplayCard({ result, setup }: { result: ReplayPolicy; setup: ExecutionReplayReport['setup'] }) {
  return (
    <article className={`replay-card card replay-card-${result.policy}`}>
      <div className="replay-card-head">
        <h3>{policyTitle[result.policy]}</h3>
        <span className="replay-status" data-status={result.status}>{resultLabel[result.status]}</span>
      </div>
      <strong className="replay-fill">{money.format(result.filledNotionalUsd)}</strong>
      <span className="replay-fill-caption">Estimated fill · {result.fillPct.toFixed(1)}% of target size</span>
      <div className="replay-fill-track" aria-hidden="true"><div style={{ width: `${Math.min(result.fillPct, 100)}%` }} /></div>
      <div className="replay-card-foot">
        <span>{result.policy === 'immediate' ? 'One order' : `${setup.slices} orders, ${seconds(setup.intervalMs)} apart`}</span>
        <span>{result.blockedOrders > 0 ? `${result.blockedOrders} ${result.blockedOrders === 1 ? 'order' : 'orders'} blocked` : `${size.format(result.unfilledBase)} SOL unfilled`}</span>
      </div>
    </article>
  );
}

function ReplayOrderDetails({ order, index, report }: { order: ReplayOrder; index: number; report: ExecutionReplayReport }) {
  const { observedBook } = order;
  return (
    <details className="replay-order">
      <summary>
        <span className="replay-order-time"><strong>Order {index + 1}</strong><span>+{seconds(order.arrivalMs - report.decision.offsetMs)}</span></span>
        <span className="replay-order-fill">{size.format(order.filledBase)} / {size.format(order.requestedBase)} SOL</span>
        <span className="replay-order-outcome"><span className="replay-status" data-status={order.status}>{orderLabel[order.status]}</span><span className="replay-order-expand" aria-hidden="true">+</span></span>
      </summary>
      <div className="replay-order-details">
        <p>{outcomeReason(order, report.effectiveMaxBookAgeMs)}</p>
        <dl>
          <div><dt>Estimated fill</dt><dd>{accounting.format(order.notionalUsd)}</dd></div>
          <div><dt>Estimated taker fee</dt><dd>{accounting.format(order.feeUsd)}</dd></div>
          <div><dt>Phoenix book</dt><dd>{observedBook ? `Slot ${observedBook.slot} · ${observedBook.slotIndex === null ? 'snapshot' : `update ${observedBook.slotIndex}`} · ${observedBook.ageMs}ms old` : 'Unavailable at arrival'}</dd></div>
        </dl>
      </div>
    </details>
  );
}

export default function ExecutionReplay() {
  const [report, setReport] = useState<ExecutionReplayReport>();
  const [error, setError] = useState('');
  const [notional, setNotional] = useState('');
  const [request, setRequest] = useState<{ notional?: string }>({});
  const [pending, setPending] = useState(true);
  const [selected, setSelected] = useState<ReplayPolicy['policy']>('sliced');

  useEffect(() => {
    const controller = new AbortController();
    getExecutionReplay(request.notional, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setReport(result);
      setNotional(String(result.setup.notionalUsd));
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'The execution replay could not load.');
    }).finally(() => {
      if (!controller.signal.aborted) setPending(false);
    });
    return () => controller.abort();
  }, [request]);

  function load(next?: string) {
    setError('');
    setPending(true);
    setRequest({ notional: next });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pending && Number(notional) !== report?.setup.notionalUsd) load(String(Number(notional)));
  }

  const policy = report?.results.find(result => result.policy === selected);
  const appliedSize = report && (Number.isInteger(report.setup.notionalUsd) ? money : accounting).format(report.setup.notionalUsd);
  return (
    <section className="execution-replay" id="execution-replay" aria-labelledby="execution-replay-title">
      <header className="replay-heading">
        <div>
          <p>Recorded paper replay · Phoenix SOL-PERP</p>
          <h2 id="execution-replay-title">Compare execution</h2>
          {report && <p>One order versus timed slices on the same recorded market.</p>}
        </div>
        {report && (
          <dl className="replay-parameters">
            <div><dt>{report.setup.side === 'buy' ? 'Buy limit' : 'Sell limit'}</dt><dd>{price.format(report.decision.limitPriceUsd)}</dd></div>
            <div><dt>Price cap</dt><dd>{report.setup.capBps} bps</dd></div>
            <div><dt>Order delay</dt><dd>{report.setup.latencyMs}ms</dd></div>
          </dl>
        )}
      </header>

      {report && (
        <form className="replay-size-form" onSubmit={submit}>
          <label htmlFor="replay-notional">Target order size</label>
          <div className="replay-size-field field">
            <input id="replay-notional" type="number" inputMode="decimal" min="0.01" step="0.01" required value={notional}
              disabled={pending} onChange={event => setNotional(event.target.value)} />
            <span>USD</span>
          </div>
          <button type="submit" className="replay-run" disabled={pending || Number(notional) === report.setup.notionalUsd}>Run replay</button>
          <p>Showing {appliedSize} target</p>
        </form>
      )}

      {(pending || error) && (
        <div className="replay-loading">
          <p role="status">{error || 'Loading the recorded execution comparison…'}</p>
          {error && !report && <button type="button" className="review-link" onClick={() => load(request.notional)}>Try again</button>}
        </div>
      )}

      {report && policy && (
        <>
          <div className="replay-comparison">
            {report.results.map(result => <ReplayCard key={result.policy} result={result} setup={report.setup} />)}
          </div>
          <section className="replay-timeline" aria-labelledby="replay-timeline-title">
            <div className="replay-timeline-head">
              <div><h3 id="replay-timeline-title">Order timeline</h3><p>Time since the decision. Open an order to see its evidence.</p></div>
              <div className="mode-control" role="group" aria-label="Execution policy">
                {report.results.map(result => (
                  <button key={result.policy} type="button" aria-pressed={selected === result.policy} onClick={() => setSelected(result.policy)}>{policyTitle[result.policy]}</button>
                ))}
              </div>
            </div>
            <div className="replay-orders" key={policy.policy}>
              {policy.orders.map((order, index) => <ReplayOrderDetails key={order.arrivalMs} order={order} index={index} report={report} />)}
            </div>
            <p className="replay-shortfall">
              {policy.implementationShortfallUsd !== null ? `Total modeled shortfall ${accounting.format(policy.implementationShortfallUsd)}, including the price move on unfilled size.`
                : policy.blockedOrders > 0 ? 'Total execution cost is unscored because a scheduled order lacked fresh evidence.'
                  : 'Total execution cost is unscored because the closing benchmark is unavailable.'}
            </p>
          </section>
          <footer className="replay-footer">
            <p>Single-leg estimates use displayed Phoenix liquidity and recorded taker fees.</p>
            <div><a href="/api/execution-replay/tape">Download market tape</a><a href={executionReplayUrl(String(report.setup.notionalUsd))} target="_blank" rel="noreferrer">Replay report ↗</a></div>
          </footer>
        </>
      )}
    </section>
  );
}
