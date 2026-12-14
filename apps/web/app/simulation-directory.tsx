import { useId, useState } from 'react';
import Link from 'next/link';
import type { ArenaSimulation } from '@market-reps/arena-contract';
import { activeRun, paperUsd } from './simulation-landscape';

const traceColors = ['#d4d4d4', '#999999', '#b7b7b7', '#808080', '#a6a6a6', '#c5c5c5'];

function PerformancePlot({ runs, highlighted, colors }: {
  runs: ArenaSimulation[];
  highlighted: string;
  colors: Map<string, string>;
}) {
  const fillId = useId();
  const series = runs.filter(run => run.curve.length);
  if (!series.length) return <p className="run-plot-empty">Waiting for the first P&amp;L sample.</p>;
  let low = 0;
  let high = 0;
  for (const run of series) {
    for (const value of run.curve) {
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
  }
  const y = (v: number) => high === low ? 78 : 8 + (high - v) / (high - low) * 140;
  const subject = runs.length === 1 ? runs[0].label : `${series.length} strategies`;
  const traces = series.map(run => {
    const last = run.curve.length - 1;
    const x = (i: number) => 3 + i / Math.max(1, last) * 994;
    const path = run.curve.map((v, i) => (i ? 'L' : 'M') + x(i) + ',' + y(v)).join(' ');
    return { run, path, endX: x(last), endY: y(run.curve[last]) };
  });
  const focus = traces.find(trace => trace.run.id === highlighted) ?? traces[0];
  return (
    <>
      <div className="run-history" role="img" aria-label={subject + ': realized paper P&L in USD, from each run’s first to latest sample'}>
        <div className="run-scale" aria-hidden="true">
          <span>{paperUsd.format(high)}</span>
          {low !== high && <span>{paperUsd.format(low)}</span>}
        </div>
        <svg viewBox="0 0 1000 156" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id={fillId} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="156">
              <stop stopColor="#ddd" stopOpacity=".13" />
              <stop offset="1" stopColor="#ddd" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[8, 43, 78, 113, 148].map(tick => <path key={tick} className="run-gridline" d={'M0,' + tick + ' H1000'} />)}
          <path fill={'url(#' + fillId + ')'} d={focus.path + ' V156 H3 Z'} />
          {[...traces.filter(trace => trace !== focus), focus].map(trace => (
            <g key={trace.run.id} className={trace === focus ? 'run-primary-trace' : undefined}
               style={{ color: trace === focus ? '#e4e4e4' : colors.get(trace.run.id) }}>
              <path className="run-trace" d={trace.path}><title>{trace.run.label} · {trace.run.market}</title></path>
              <circle cx={trace.endX} cy={trace.endY} r={trace === focus ? 3.5 : 2} />
            </g>
          ))}
        </svg>
        <div className="run-axis"><span>First sample</span><span>Latest sample</span></div>
      </div>
      {series.length < runs.length && <p className="run-sample-note">{runs.length - series.length} awaiting a first sample</p>}
    </>
  );
}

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
            {discover ? <h1 id="runs-title">Discover simulations</h1> : (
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
                      <td>{r.trades}</td>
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
          <p className="run-plot-empty">{status === 'loading' ? 'Published strategies appear here as their owners share them.' : status === 'unavailable' && !published.length ? 'Public results are unavailable.' : search ? 'No simulations match your search.' : runningOnly ? 'No running strategies in these results.' : 'No public simulations have been published yet.'} {!search && <a href="/round">Explore the recorded round</a>}</p>
        )}
        {!discover && <div className="runs-discover"><Link href="/discover">View all simulations</Link></div>}
      </div>
    </section>
  );
}
