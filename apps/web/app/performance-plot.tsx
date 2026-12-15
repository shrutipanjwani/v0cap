import { useId } from 'react';
import type { ArenaSimulation } from '@market-reps/arena-contract';
import { paperUsd } from './simulation-landscape';
import './performance-plot.css';

export const traceColors = ['#d4d4d4', '#999999', '#b7b7b7', '#808080', '#a6a6a6', '#c5c5c5'];

export default function PerformancePlot({ runs, highlighted, colors }: {
  runs: Pick<ArenaSimulation, 'id' | 'label' | 'market' | 'curve'>[];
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
              <path className="run-trace" d={trace.path}><title>{`${trace.run.label} · ${trace.run.market}`}</title></path>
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
