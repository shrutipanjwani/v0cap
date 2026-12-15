'use client';
import ReplayLink from './replay-link';

import type { ArenaSimulation } from '@market-reps/arena-contract';
import Link from 'next/link';
import { useState } from 'react';
import ExperimentComparison from './experiment-comparison';
import { SharedDecision } from './discovery';
import PairWindows from './pair-windows';
import RunEquityDetail from './run-equity-detail';
import PerformancePlot, { traceColors } from './performance-plot';
import SimulationDirectory from './simulation-directory';
import { activeRun, paperUsd } from './simulation-landscape';
import { usePublicSimulations } from './use-public-simulations';

type Props = { simulation?: string; initial?: ArenaSimulation[]; decision?: number };

export default function ArenaBoard({ simulation, initial, decision }: Props) {
  const { published, status } = usePublicSimulations(initial);
  const [runningOnly, setRunningOnly] = useState(false);
  const [highlight, setHighlight] = useState('');

  if (!simulation) return <SimulationDirectory discover published={published} status={status}
    runningOnly={runningOnly} setRunningOnly={setRunningOnly} />;

  const run = published.find(row => row.id === simulation);
  const rows = run ? published.filter(row => row.cohort === run.cohort) : [];
  const pair = run?.pair;
  const showWindows = pair && rows.filter(row => row.pair?.experiment_id === pair.experiment_id).length === 2;
  const colors = new Map(rows.map((row, i) => [row.id, traceColors[i % traceColors.length]]));
  const focus = rows.find(row => row.id === highlight) ?? run;

  return (
    <section className="run-directory arena-detail">
      <div className="runs-inner">
        <Link className="arena-return" href="/arena">All simulations</Link>
        {run && focus ? <>
          <header className="runs-heading">
            <div>
              <h1>{run.label}</h1>{run.fork && <ReplayLink href={'/strategies?fork='+run.id}>Fork strategy</ReplayLink>}
              {pair && <p>{pair.hypothesis_title}</p>}
            </div>
          </header>
          {run.privateScore ? <p>Only the score is shared. <Link href="/arena">View the leaderboard</Link></p> : <section className="arena-comparison" aria-label="Published paper performance">
            <header className="arena-strip">
              <span className="run-status" data-live={status === 'ready' && activeRun(run)}>{run.status}</span>
              <span>{run.market}</span><span>{run.mode} paper</span>
              {run.agent && <span>{run.agent.trader} · {run.agent.name}</span>}
            </header>
            {run.mode!=='Replay' && (run.markedNetUsd!==undefined || run.equity?.length) ? <RunEquityDetail key={run.id} run={run} rows={rows}/> : <div className="arena-stage">
              <div className="arena-chart">
                <div className="run-preview-head"><div>
                  <span>Realized paper P&amp;L</span>
                  <strong>{focus.pnl === null ? 'Awaiting result' : paperUsd.format(focus.pnl)}</strong>
                </div></div>
                <PerformancePlot runs={rows} highlighted={focus.id} colors={colors} />
              </div>
              <aside className="arena-variants" aria-label="Strategies in this cohort">
                <h2>Strategies</h2>
                {rows.map(row => <Link key={row.id} href={'/arena?simulation=' + encodeURIComponent(row.id)}
                  aria-current={row.id === simulation ? 'page' : undefined}
                  onFocus={() => setHighlight(row.id)} onBlur={() => setHighlight('')}
                  onMouseEnter={() => setHighlight(row.id)} onMouseLeave={() => setHighlight('')}>
                  <strong>{row.label}</strong>
                  <span>{row.trades} closed {row.trades === 1 ? 'trade' : 'trades'} · {row.pnl === null ? 'Unscored' : paperUsd.format(row.pnl)}</span>
                </Link>)}
              </aside>
            </div>}
          </section>}
          {status === 'unavailable' && <p role="status">Public feed disconnected. Showing the last received results.</p>}
          <ExperimentComparison selected={simulation} rows={rows.flatMap(row => row.experiment
            ? [{ id: row.id, label: row.label, experiment: row.experiment }] : [])} />
          {Number.isSafeInteger(decision) && decision!>0 && !showWindows && <SharedDecision id={simulation} sequence={decision!}/>}
          {showWindows && <PairWindows key={pair.experiment_id} id={pair.experiment_id} title="Decision windows" decision={decision} />}
        </> : <header className="runs-heading"><h1 role="status">{status === 'loading'
          ? 'Loading simulation…' : status === 'unavailable' ? 'Public feed unavailable' : 'Simulation unavailable'}</h1></header>}
      </div>
    </section>
  );
}
