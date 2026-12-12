'use client';

import { useEffect, useState } from 'react';
import type { ExecutionStudy, ExecutionStudyResult } from '@market-reps/arena-contract';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const amount = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
const time = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
const sol = (value: number) => amount.format(value) + ' SOL';
const pnl = (value: number | null) => value === null ? 'Unavailable' : usd.format(value);
const ratio = (filled: number, target: number) => target > 0 ? percent.format(filled / target) : 'No orders';

function ComparisonTable({ immediate, challenger, challengerLabel, label }: {
  immediate: ExecutionStudyResult; challenger: ExecutionStudyResult; challengerLabel: string; label: string;
}) {
  const rows: [string, (result: ExecutionStudyResult) => string][] = [
    ['Entry filled / target', row => sol(row.filledBase) + ' / ' + sol(row.requestedBase)],
    ['Entry fill rate', row => ratio(row.filledBase, row.requestedBase)],
    ['Exit filled / held', row => sol(row.exitedBase) + ' / ' + sol(row.filledBase)],
    ['Exit fill rate', row => ratio(row.exitedBase, row.filledBase)],
    ['Peak leftover exposure', row => sol(row.peakLeftoverBase)],
    ['Windows with leftover exposure', row => String(row.windowsWithLeftover)],
    ['Orders without usable book evidence', row => String(row.blockedOrders)],
    ['Modeled taker fees', row => usd.format(row.feesUsd)],
    ['Realized P&L after taker fees', row => pnl(row.realizedNetUsd)],
    ['P&L with open exposure marked', row => pnl(row.markedNetUsd)],
  ];
  return <table aria-label={label}>
    <thead><tr><th scope="col">Measure</th><th scope="col">Single order</th><th scope="col">{challengerLabel}</th></tr></thead>
    <tbody>{rows.map(([name, read]) => <tr key={name}>
      <th scope="row">{name}</th><td>{read(immediate)}</td><td>{read(challenger)}</td>
    </tr>)}</tbody>
  </table>;
}

export default function ExecutionComparison({ url, token }: { url: string; token: string }) {
  const [study, setStudy] = useState<ExecutionStudy>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [policy, setPolicy] = useState<'slicedExit' | 'sliced'>('slicedExit');

  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { headers: { Authorization: 'Bearer ' + token }, signal: controller.signal })
      .then(async response => {
        const output = await response.json();
        if (!response.ok) throw new Error(output.error || 'The SOL execution comparison is unavailable.');
        if (!controller.signal.aborted) setStudy(output);
      }).catch(cause => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'The SOL execution comparison could not load.');
      });
    return () => controller.abort();
  }, [url, token, retry]);

  if (error) return <p role="alert">{error} <button type="button" className="review-link" onClick={() => {
    setError('');
    setRetry(count => count + 1);
  }}>Retry comparison</button></p>;
  if (!study) return <p role="status">Replaying both execution policies…</p>;
  const challengerLabel = policy === 'slicedExit' ? 'Sliced exits' : 'Sliced entry + exit';
  return <section className="forward-summary" aria-label="SOL execution comparison">
    <p className="thesis-note">{study.market} · {usd.format(study.notionalUsd)} per entry · {study.cutoffMs / 1000}s book cutoff · {study.capBps} bps price cap</p>
    <label className="thesis-field">Execution challenger
      <select value={policy} onChange={event => setPolicy(event.target.value === 'sliced' ? 'sliced' : 'slicedExit')}>
        <option value="slicedExit">Sliced exits only</option>
        <option value="sliced">Sliced entry and exit</option>
      </select>
    </label>
    <p className="thesis-note">{policy === 'slicedExit' ? 'The original entry fills are identical. Each exit splits the filled position into ' : 'Each entry and exit splits into '}
      {study.slices} clips spaced {study.intervalMs / 1000}s apart. Both policies use the same locked signals, price caps, and first scheduled exit time.</p>
    <div className="forward-variants">{study.variants.map(variant => {
      const traded = variant.windows.some(window => window.signalAt !== null);
      return <article className="forward-variant" key={variant.reference}>
        <header><strong>{variant.name}</strong><span>Locked rule <code>{variant.fingerprint.slice(0, 8)}</code></span></header>
        {traded ? <>
          <ComparisonTable immediate={variant.immediate} challenger={variant[policy]} challengerLabel={challengerLabel}
            label={variant.name + ' execution comparison'} />
          <details className="evidence">
            <summary>Inspect replay windows</summary>
            {variant.windows.map((window, i) => <div className="thesis-window" key={window.startAt}>
              <strong>Window {i + 1}</strong>
              {window.immediate && window[policy] && window.signalAt !== null ? <>
                <p>Locked entry signal at {time.format(window.signalAt)}</p>
                <ComparisonTable immediate={window.immediate} challenger={window[policy]} challengerLabel={challengerLabel}
                  label={`Window ${i + 1} execution comparison`} />
              </> : <p>The locked signal triggered no entry in this window.</p>}
            </div>)}
          </details>
        </> : <p>The locked signal triggered no entries under either policy.</p>}
      </article>;
    })}</div>
    <p className="thesis-note">Both policies replay independent windows. Realized P&amp;L deducts all executed taker fees. Marked P&amp;L values any leftover inventory at the same fresh end-of-window midpoint. Funding is excluded from this tape comparison.</p>
  </section>;
}
