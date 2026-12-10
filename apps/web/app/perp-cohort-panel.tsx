'use client';

import { useState } from 'react';
import type { PerpCohortSummary } from '@market-reps/arena-contract';

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export default function PerpCohortPanel({ cohort }: { cohort?: PerpCohortSummary }) {
  const [status, setStatus] = useState('');
  const best = cohort?.standings[0]?.netPnlUsd;
  const leaders = best === null || best === undefined ? [] : cohort?.standings.filter(row => row.netPnlUsd === best) ?? [];

  async function copyPrompt() {
    const prompt = `Give me five distinct SOL-PERP strategy drafts for a locked v0cap.trade trial on Phoenix. Use the same momentum trigger, sizing, execution, and exit rules for every draft. Include one pure momentum control and four genuinely different Phoenix perp-flow confirmations. For each flow confirmation, propose minimum taker volume in USD and a minimum taker-buy share between 0.5 and 1. Do not predict results. Return only a JSON array for perp-drafts.json, with each draft shaped like {"name":"Momentum","confirmation":{"kind":"momentum"}} or {"name":"Perp trade flow","confirmation":{"kind":"perp-flow","minUsd":1000,"minBuyShare":0.6}}. Keep names unique and at most 48 characters.`;
    try {
      await navigator.clipboard.writeText(prompt);
      setStatus('Prompt copied. Paste it into your assistant.');
    } catch {
      setStatus('Clipboard unavailable. Open the agent guide for the draft format.');
    }
  }

  return (
    <details className="evidence strategy-evidence strategy-earlier">
      <summary>Compare a cohort of strategies <span aria-hidden="true">+</span></summary>
      {cohort && <>
        <p className="strategy-caption">{cohort.standings.length} locked drafts · {cohort.comparableTrials} shared windows out of {cohort.triggeredTrials} momentum triggers</p>
        {best !== null && best !== undefined && leaders.length > 0 && <p className="strategy-qualification">{leaders.length > 1
          ? `${leaders.length} drafts tied for the highest observed paper P&L at ${dollars.format(best)}.`
          : `${leaders[0].candidate.name} had the highest observed paper P&L.`}</p>}
        <table className="cohort-results">
          <thead><tr><th scope="col">Strategy</th><th scope="col">Paper P&L</th><th scope="col">Decisions</th></tr></thead>
          <tbody>{cohort.standings.map(row => (
            <tr key={row.candidate.name}>
              <th scope="row">{row.candidate.name}<small>{row.candidate.confirmation.kind === 'momentum' ? 'Momentum trigger' : `${dollars.format(row.candidate.confirmation.minUsd)} minimum · ${Math.round(row.candidate.confirmation.minBuyShare * 100)}% buys`}</small></th>
              <td>{row.netPnlUsd === null ? 'Unscored' : dollars.format(row.netPnlUsd)}</td>
              <td>{row.closedTrades} closed · {row.stayedFlat} flat</td>
            </tr>
          ))}</tbody>
        </table>
      </>}
      <div className="strategy-sharing">
        <span>Export drafts from your assistant and lock them before capturing a fresh tape.</span>
        <div><button type="button" className="review-link" onClick={() => void copyPrompt()}>Copy prompt for five drafts</button><a href="/ai.txt" target="_blank" rel="noreferrer">Agent guide ↗</a></div>
        {status && <span role="status">{status}</span>}
      </div>
    </details>
  );
}
