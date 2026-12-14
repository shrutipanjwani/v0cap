'use client';
import { useState } from 'react';
import { usePublicSimulations } from './use-public-simulations';
import SimulationDirectory from './simulation-directory';

const money = (v: number) =>
  v.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
const colors = ['#88dec8', '#dfac72', '#a0aadf', '#db98b3', '#c2d588'];
export default function ArenaBoard({ simulation = '' }: { simulation?: string }) {
  const { published, status } = usePublicSimulations();
  const [runningOnly, setRunningOnly] = useState(false);
  const [selected, select] = useState(''),
    [highlight, focus] = useState(simulation);
  const all = published,
    cohorts = [...new Set(all.map((row) => row.cohort))];
  const group = cohorts.includes(selected)
      ? selected
      : (published.find((r) => r.id === simulation)?.cohort ?? cohorts[0]),
    rows = all
      .filter((r) => r.cohort === group)
      .sort((a, b) => Number(b.eligible) - Number(a.eligible) || (b.pnl ?? -Infinity) - (a.pnl ?? -Infinity));
  const points = rows.flatMap((r) => r.curve),
    lo = Math.min(0, ...points),
    hi = Math.max(0, ...points);
  const x = (i: number, n: number) => 4 + (n > 1 ? i / (n - 1) : 0) * 592,
    y = (v: number) => 12 + ((hi - v) / (hi - lo || 1)) * 130;
  const active = rows.find((r) => r.id === highlight);
  if (!simulation) return <SimulationDirectory discover published={published} status={status}
    runningOnly={runningOnly} setRunningOnly={setRunningOnly} />;
  if (!rows.length) return <section className="sim-board board-empty"><h2>Public simulations</h2><p role="status">{status === 'loading'
    ? 'Loading public simulations…' : status === 'unavailable' ? 'Public feed unavailable.' : 'No simulations have been published yet.'}</p></section>;
  return (
    <section className="sim-board" aria-label="Simulation Arena">
      <header>
        <div>
          <span className="board-kicker">SIMULATION ARENA</span>
          <h2>{rows[0].market + ' simulations'}</h2>
        </div>
        {cohorts.length > 1 ? (
          <select
            aria-label="Compare round"
            value={group}
            onChange={(e) => {
              select(e.target.value);
              focus('');
            }}
          >
            {cohorts.map((g, i) => (
              <option key={g} value={g}>
                {all.find((r) => r.cohort === g)?.market + ' · round ' + (i + 1)}
              </option>
            ))}
          </select>
        ) : (
          <span className="board-tag">Published run</span>
        )}
      </header>
      <div className="board-meta">
        {rows[0]?.market} <span>/</span>{' '}
        {rows[0].mode + ' round'} <span>/</span>{' '}
        {rows[0]?.funding ? 'Funding reconciled' : 'Before funding'}
      </div>
      <div className="board-plot">
        <div>
          <small>Realized paper P&amp;L</small>
          <strong>{active ? (active.pnl === null ? 'Unscored' : money(active.pnl)) : 'USD'}</strong>
        </div>
        {points.length > 0 ? (
          <svg
            viewBox="0 0 600 156"
            preserveAspectRatio="none"
            role="img"
            aria-label="Recorded cumulative realized paper profit and loss by strategy"
          >
            {[12, 55, 99, 142].map((n) => (
              <line key={n} x1="0" x2="600" y1={n} y2={n} stroke="#344641" strokeDasharray="2 5" />
            ))}
            {rows.map((r, i) => (
              <polyline
                key={r.id}
                points={r.curve.map((v, j) => x(j, r.curve.length) + ',' + y(v)).join(' ')}
                fill="none"
                stroke={colors[i % colors.length]}
                strokeWidth={highlight === r.id ? 3 : 2}
                opacity={!highlight || highlight === r.id ? 1 : 0.3}
                vectorEffect="non-scaling-stroke"
                onMouseEnter={() => focus(r.id)}
              >
                <title>{r.label}</title>
              </polyline>
            ))}
          </svg>
        ) : (
          <p>
            {rows[0]?.mode === 'Continuous'
              ? 'Waiting for a closed paper position with funding accounted for.'
              : 'Waiting for the first completed window.'}
          </p>
        )}
        <div className="plot-scale">
          <span>Round start</span>
          <span>{active?.label ?? 'Latest window'}</span>
        </div>
      </div>
      <div className="board-scroll">
        <table>
          <thead>
            <tr>
              <th>Strategy</th>
              <th>Net P&amp;L</th>
              <th>Closed</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.id}>
                <th>
                  <button
                    aria-pressed={highlight === r.id}
                    onMouseEnter={() => focus(r.id)}
                    onFocus={() => focus(r.id)}
                    onClick={() => focus(highlight === r.id ? '' : r.id)}
                  >
                    <i style={{ background: colors[i % colors.length] }} />
                    {r.eligible ? '#' + (i + 1) + ' ' : ''}
                    {r.label}
                  </button>
                </th>
                <td>{r.pnl === null ? 'Unscored' : money(r.pnl)}</td>
                <td>{r.trades}</td>
                <td>{r.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <footer>
        {status === 'unavailable'
          ? 'Community feed unavailable.'
          : status === 'loading'
            ? 'Loading public rounds…'
            : published.length + ' published simulation' + (published.length === 1 ? '' : 's')}
        <a href="/terminal?view=workspace&new=1">
          Start a simulation
        </a>
      </footer>
      {published.length > 0 && (
        <div className="board-scroll">
          <table aria-label="Every public simulation">
            <thead>
              <tr>
                <th>Every public simulation</th>
                <th>Market</th>
                <th>Mode</th>
                <th>Drawdown</th>
              </tr>
            </thead>
            <tbody>
              {published.map((row) => (
                <tr key={row.id}>
                  <th>
                    <button
                      onClick={() => {
                        select(row.cohort);
                        focus(row.id);
                      }}
                    >
                      {row.label}
                    </button>
                  </th>
                  <td>{row.market}</td>
                  <td>{row.mode}</td>
                  <td>{row.drawdown === null ? 'Unscored' : money(row.drawdown)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="board-caption">
        Ranks compare scored variants within their round. Forward ranking requires reconciled funding and
        closed exposure.
      </p>
    </section>
  );
}
