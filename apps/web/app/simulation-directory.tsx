import ExperimentComparison from './experiment-comparison';
import { useState } from 'react';
import Link from 'next/link';
import type { ArenaSimulation } from '@market-reps/arena-contract';
import { activeRun, paperUsd } from './simulation-landscape';

import PerformancePlot, { traceColors } from './performance-plot';

type Props = {
  discover?: boolean;
  published: ArenaSimulation[];
  status: 'ready' | 'loading' | 'unavailable';
  runningOnly: boolean;
  setRunningOnly: (value: boolean) => void;
};

export default function SimulationDirectory({ published, status, runningOnly, setRunningOnly, discover = false }: Props) {
  const [query, setQuery] = useState('');
  const search = query.trim().toLowerCase();
  const [selected, select] = useState('');
  const [highlighted, highlight] = useState('');
  const ranks = new Map<string, number>();
  const cohorts = new Map<string, ArenaSimulation[]>();
  for (const row of published) {
    if (!row.eligible || row.pnl === null) continue;
    const group = cohorts.get(row.cohort);
    if (group) group.push(row);
    else cohorts.set(row.cohort, [row]);
  }
  for (const group of cohorts.values()) {
    group.sort((a, b) => b.pnl! - a.pnl!);
    let rank = 1;
    group.forEach((r, i) => {
      if (i && r.pnl !== group[i - 1].pnl) rank = i + 1;
      ranks.set(r.id, rank);
    });
  }
  const rows = published.filter(r => {
    if (runningOnly && !activeRun(r)) return false;
    if (!search) return true;
    return [r.label, r.market, r.mode, r.agent?.name, r.agent?.trader, r.agent?.host]
      .some(value => value?.toLowerCase().includes(search));
  }).sort((a, b) =>
    Number(activeRun(b)) - Number(activeRun(a)) || a.cohort.localeCompare(b.cohort) ||
    (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity));
  const run = rows.find(r => r.id === selected);
  const colors = new Map(published.map((r, i) => [r.id, traceColors[i % traceColors.length]]));
  return (
    <section id="public-runs" className="run-directory" aria-labelledby="runs-title">
      <div className="runs-inner">
        <header className="runs-heading">
          <div>
            {discover ? <h1 id="runs-title">Arena</h1> : (
              <>
                <h2 id="runs-title">Arena</h2>
                <p>Run each variation at live market prices with virtual money, and v0cap ranks them by return. You choose which go live. Keep your edge private until you wanna publish.</p>
              </>
            )}
          </div>
          <div className="runs-filter" role="group" aria-label="Filter public simulations">
            <button type="button" aria-pressed={!runningOnly} onClick={() => setRunningOnly(false)}>All</button>
            <button type="button" aria-pressed={runningOnly} onClick={() => setRunningOnly(true)}>Running</button>
          </div>
        </header>
        {discover && (
          <label className="discover-search">
            Search public simulations
            <input type="search" value={query} onChange={event => setQuery(event.target.value)}
              placeholder="Strategy, market, trader or agent" />
          </label>
        )}
        {status === 'unavailable' && <p className="runs-notice" role="status">Public feed disconnected.{published.length > 0 && ' Showing the last received results.'}</p>}
        {rows.length > 0 ? (
          <>
            {discover && <ExperimentComparison selected={selected} rows={rows.flatMap(r=>r.experiment?[{id:r.id,label:r.label,experiment:r.experiment}]:[])} />}
            <div className="run-preview">
              <div className="run-preview-head">
                <div><span>Realized paper P&amp;L</span><strong>{run ? (run.pnl === null ? 'Unscored' : paperUsd.format(run.pnl)) : `${rows.length} ${rows.length === 1 ? 'simulation' : 'simulations'}`}</strong></div>
                <label>Strategy
                  <select value={run?.id ?? ''} onChange={event => select(event.target.value)}>
                    <option value="">All strategies</option>
                    {rows.map(r => <option key={r.id} value={r.id}>{r.label} · {r.market} · {r.mode}</option>)}
                  </select>
                </label>
              </div>
              <PerformancePlot runs={run ? [run] : rows} highlighted={highlighted} colors={colors} />
            </div>
            <div className="board-scroll runs-table" tabIndex={0} role="region" aria-label="Public simulation results">
              <table>
                <thead><tr>{['Strategy', 'Trader / agent', 'Round rank', 'Status', 'Closed trades', 'P&L / closed trade', 'Max drawdown', 'Paper P&L'].map(s => <th scope="col" key={s}>{s}</th>)}</tr></thead>
                <tbody>
                  {rows.map(r => (
                    <tr key={r.id} data-selected={r.id === (run?.id ?? highlighted)}
                        onMouseEnter={() => highlight(r.id)} onMouseLeave={() => highlight('')}>
                      <th scope="row">
                        <a href={'/arena?simulation=' + encodeURIComponent(r.id)} onFocus={() => highlight(r.id)} onBlur={() => highlight('')}>
                          {r.curve.length > 0 && <i className="run-key" aria-hidden="true" style={{ backgroundColor: colors.get(r.id) }} />}
                          {r.label}
                        </a>
                        <small>{r.market} · {r.mode}</small>
                      </th>
                      <td>{r.agent ? <>{r.agent.trader}<small>{r.agent.name} · {r.agent.host}</small></> : 'Unattributed'}</td>
                      <td>{ranks.has(r.id) ? '#' + ranks.get(r.id) : 'Pending'}</td>
                      <td><span className="run-status" data-live={status === 'ready' && activeRun(r)}>{status === 'unavailable' ? 'Last seen: ' : ''}{r.status}</span></td>
                      <td>{r.experiment?.cash ? 'No trades (0/' + (r.experiment.windows ?? 0) + ' windows)' : r.trades}</td>
                      <td>{r.pnl !== null && r.trades > 0 ? paperUsd.format(r.pnl / r.trades) : 'N/A'}</td>
                      <td>{r.drawdown === null ? <span title="No realized drawdown reported">N/A</span> : paperUsd.format(r.drawdown)}</td>
                      <td>{r.pnl === null ? 'Unscored' : paperUsd.format(r.pnl)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <p className="run-plot-empty">{status === 'loading' ? 'Published strategies appear here as their owners share them.' : status === 'unavailable' && !published.length ? 'Public results are unavailable.' : search ? 'No simulations match your search.' : runningOnly ? 'No running strategies in these results.' : 'No public simulations have been published yet.'}</p>
        )}
        {!discover && <div className="runs-discover"><Link href="/arena">View all simulations</Link></div>}
      </div>
    </section>
  );
}
