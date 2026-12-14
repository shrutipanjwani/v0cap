'use client';
import { useEffect, useMemo, useState, type PointerEvent } from 'react';
import { width, height, project, useRidgeMotion, type Inspection } from './ridge-motion';
import type { ArenaSimulation } from '@market-reps/arena-contract';

export const activeRun = (r: ArenaSimulation) => ['Running', 'running', 'Recording', 'Awaiting book'].includes(r.status);
export const paperUsd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const amount = (value: number | null) => (value === null ? 'Awaiting score' : paperUsd.format(value));

export default function SimulationLandscape({
  rows,
  feedStatus,
}: {
  rows: ArenaSimulation[];
  feedStatus: 'loading' | 'ready' | 'unavailable' | 'recorded';
}) {
  const connected = feedStatus === 'ready';
  const layers = useMemo(() => project(rows), [rows]);
  const [selected, select] = useState('');
  const [inspection, inspect] = useState<Inspection | null>(null);
  const [featured, setFeatured] = useState(0);
  useEffect(() => {
    if (selected || rows.length < 2 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timer = window.setInterval(() => setFeatured((i) => (i + 1) % rows.length), 7000);
    return () => window.clearInterval(timer);
  }, [selected, rows.length]);
  const layer =
    layers.find((item) => item.run.id === inspection?.id) ??
    layers.find((item) => item.run.id === selected) ??
    layers[featured % layers.length];
  const motion = useRidgeMotion(layers, layer?.run.id, inspection);
  if (!layer) return <section className="landscape"><header><h2>Live strategy arena</h2></header>
    <p className="run-plot-empty" role="status">{feedStatus === 'loading' ? 'Connecting to the Arena…' : feedStatus === 'unavailable'
      ? 'Public feed unavailable.' : 'No public runs yet. Published strategies will appear here.'}</p></section>;
  const active = layer.run;
  const showDetail = active.id === inspection?.id;
  const index =
    inspection?.sample == null ? layer.points.length - 1 : Math.min(inspection.sample, layer.points.length - 1);
  function inspectPlot(event: PointerEvent<SVGSVGElement>) {
    const target = motion.hit(event.clientX, event.clientY);
    if (target?.id === inspection?.id && target?.sample === inspection?.sample) return;
    if (target) select(target.id);
    inspect(target);
  }
  function inspectRun(id: string) {
    select(id);
    inspect({ id, sample: null });
  }
  const live = rows.some(activeRun);
  return (
    <section
      className="landscape"
      aria-labelledby="strategy-arena-title"
      onKeyDown={(e) => {
        if (e.key === 'Escape') inspect(null);
      }}
    >
      <header>
        <h2 id="strategy-arena-title">Live strategy arena</h2>
        <span className={'stream-state ' + (connected && live ? 'on' : '')}>
          {feedStatus === 'recorded' ? 'Recorded round' : feedStatus === 'unavailable'
            ? 'Feed disconnected'
            : !connected
              ? 'Connecting to feed'
              : live
                  ? 'Live'
                  : 'Public archive'}
        </span>
      </header>
      <div ref={motion.stage} className={layers.length <= 4 ? 'ridge-stage ridge-spaced' : 'ridge-stage'}>
        <div className="ridge-plot">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            preserveAspectRatio="none"
            role="img"
            aria-label="Layered realized paper profit and loss. Choose a strategy to inspect its results."
            onPointerMove={(e) => {
              if (e.pointerType !== 'touch') inspectPlot(e);
            }}
            onPointerDown={inspectPlot}
            onPointerLeave={(e) => {
              if (e.pointerType === 'mouse') inspect(null);
            }}
          >
            <defs>
              <linearGradient id="ridge-edge">
                <stop stopColor="#fff" stopOpacity=".08" />
                <stop offset=".14" stopColor="#fff" />
              </linearGradient>
              <mask id="ridge-fade" maskUnits="userSpaceOnUse" x="0" y="0" width={width} height={height}>
                <rect width={width} height={height} fill="url(#ridge-edge)" />
              </mask>
              <linearGradient id="ridge-silver" x2="0" y2="1">
                <stop stopColor="#e2e2e2" stopOpacity=".45" />
                <stop offset=".38" stopColor="#818181" stopOpacity=".20" />
                <stop offset="1" stopColor="#242424" stopOpacity="0" />
              </linearGradient>
            </defs>
            <g mask="url(#ridge-fade)">
              {layers.map(({ run, points, path, start, end, floor, base, last, labelY }) => (
                <g key={run.id} data-run={run.id} className={'ridge-layer' + (run.id === active.id ? ' current' : '')}>
                  <path
                    className="ridge-area"
                    fill="url(#ridge-silver)"
                    d={points.length > 1 ? `${path} L${end},${floor} L${start},${floor - 8} Z` : ''}
                  />
                  <path
                    className={'ridge-line' + (points.length ? '' : ' pending')}
                    d={points.length ? path : `M${start},${base} H${end}`}
                  />
                  <path className="ridge-drop" d={`M${last.x},${last.y} V${floor}`} />
                  <circle cx={last.x} cy={last.y} r={run.id === active.id ? 3.8 : 2.6} />
                  {layers.length <= 4 && (
                    <path className="ridge-leader" d={`M${last.x},${last.y} H${last.x + 12} L982,${labelY} H1050`} />
                  )}
                </g>
              ))}
            </g>
            {layer.scale > 0 && (
              <g className="ridge-axis" aria-hidden="true">
                {[-1, 0, 1].map((tick) => {
                  const y = layer.base - tick * 68;
                  return (
                    <g key={tick}>
                      <path d={`M${layer.end},${y} l26,15 h5`} />
                      <text x={layer.end + 35} y={y + 19}>
                        {paperUsd.format(layer.scale * tick)}
                      </text>
                    </g>
                  );
                })}
                <path d={`M${layer.end + 26},${layer.base - 53} v136`} />
              </g>
            )}
            {showDetail && <circle className="ridge-marker" r="5" />}
          </svg>
          {showDetail && (
            <div id="ridge-detail" className="ridge-tooltip" role="tooltip">
              <strong>{active.label}</strong>
              <span>
                {active.market} · {connected || feedStatus === 'recorded' ? active.status : 'Last received'} · {active.trades} closed
              </span>
              {active.agent && (
                <span>
                  {active.agent.name} · {active.agent.host}
                </span>
              )}
              <div className="ridge-values">
                {inspection?.sample != null && index >= 0 && (
                  <span>
                    At sample {index + 1}
                    <b>{amount(active.curve[index])}</b>
                  </span>
                )}
                <span>
                  Latest P&amp;L<b>{amount(active.pnl)}</b>
                </span>
              </div>
            </div>
          )}
        </div>
        <div
          className="ridge-runs"
          role="group"
          aria-label="Inspect a strategy"
          onPointerLeave={(e) => {
            if (e.pointerType === 'mouse') inspect(null);
          }}
        >
          {layers.map(({ run, labelY }) => (
            <button
              type="button"
              key={run.id}
              style={layers.length <= 4 ? { top: `${(labelY / height) * 100}%` } : undefined}
              aria-pressed={run.id === active.id}
              aria-describedby={showDetail && run.id === active.id ? 'ridge-detail' : undefined}
              onPointerMove={(e) => {
                if (e.pointerType === 'mouse' && (inspection?.id !== run.id || inspection.sample !== null))
                  inspectRun(run.id);
              }}
              onFocus={() => inspectRun(run.id)}
              onBlur={() => inspect(null)}
              onClick={() => inspectRun(run.id)}
            >
              <span className="ridge-label">
                <strong>{run.label}</strong>
                <small>
                  {run.market} · {run.status}
                </small>
              </span>
              <b>{amount(run.pnl)}</b>
            </button>
          ))}
        </div>
      </div>
      <footer>
        <span>{feedStatus === 'recorded' ? 'Recorded paper P&L · After modeled fees, before funding' : 'Realized paper P&L · USD · First to latest sample'}</span>
        {feedStatus === 'recorded' && <a href="/round">Inspect the recorded round</a>}
      </footer>
    </section>
  );
}
