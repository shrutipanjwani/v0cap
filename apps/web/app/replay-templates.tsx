'use client';

import { useState } from 'react';
import { requestArena } from './arena-api';

const examples = [
  { preset: 'twap', name: 'TWAP execution', description: 'Split one entry into five timed slices. Compare its execution cost with placing the whole order immediately.' },
  { preset: 'grid', name: 'Price grid', description: 'Quote both sides two ticks apart. Replace each filled rung one level back, with inventory capped at 0.003 BTC.' },
  { preset: 'ema', name: 'EMA crossover', description: 'Enter when the 3-bar EMA crosses above the 7-bar EMA. Exit on the reverse cross.' },
  { preset: 'rsi', name: 'RSI recovery', description: 'Enter when 5-bar RSI crosses above 30. Exit when it crosses above 70.' },
] as const;

const usd = (value: number | null) => value === null ? 'Unavailable' : value.toLocaleString('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: 4,
});

function ReplayCard({ preset, name, description }: (typeof examples)[number]) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  async function replay() {
    setBusy(true);
    setResult('');
    const options = { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(preset === 'twap' ? { slices: 5 } : { preset }) };
    try {
      if (preset === 'twap') {
        type Cost = { shortfallUsd: number | null };
        const run = await requestArena<{ immediate: Cost; twap: Cost }>('/api/paper/compare-execution', options);
        setResult(`Execution shortfall including fees · Immediate ${usd(run.immediate.shortfallUsd)} · TWAP ${usd(run.twap.shortfallUsd)}`);
      } else {
        const run = await requestArena<{ fills: number; feesUsd: number; markedPnlBeforeFundingUsd: number | null }>('/api/paper/strategy-run', options);
        setResult(`${run.fills} fills · Fees ${usd(run.feesUsd)} · Marked P&L before funding ${usd(run.markedPnlBeforeFundingUsd)}`);
      }
    } catch (error) {
      setResult(error instanceof Error ? error.message : 'Replay unavailable. Try again.');
    } finally { setBusy(false); }
  }
  return <article>
    <span className="template-market">BTC-PERP · Recorded replay</span>
    <h3>{name}</h3>
    <p>{description}</p>
    <button className="replay-template-action" disabled={busy} onClick={() => void replay()}>{busy ? 'Replaying…' : 'Run replay'}</button>
    <output aria-live="polite">{result}</output>
  </article>;
}

export default function ReplayTemplates() {
  return <section aria-labelledby="replay-templates">
    <h2 id="replay-templates">Recorded BTC experiments</h2>
    <div className="template-grid">{examples.map(example => <ReplayCard key={example.preset} {...example} />)}</div>
  </section>;
}
