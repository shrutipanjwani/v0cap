'use client';

import { useState } from 'react';
import type { PaperVariant } from './continuous-paper';
import PerformancePlot, { traceColors } from './performance-plot';
import { paperUsd } from './simulation-landscape';

type Props = {
  children: React.ReactNode;
  stopButton: React.ReactNode;
  publicationAction: (v: PaperVariant) => React.ReactNode;
  variants: PaperVariant[];
  market: string;
  status: string;
  lockedAt: number;
  lastBookAt: number | null;
  missingFunding: number;
  fresh: boolean;
};

const size = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
const time = (at: number) => new Date(at).toLocaleTimeString();
const variantId = (row: PaperVariant) => row.id ?? row.reference;
const fmt = (n: number | null) => n === null ? 'Pending' : paperUsd.format(n);

export default function WorkspaceComparison({ variants, market, status, lockedAt, lastBookAt, missingFunding, fresh, children, stopButton, publicationAction }: Props) {
  const [selection, select] = useState('');
  const [hover, setHover] = useState('');
  const highlighted = hover || selection;
  const selected = variants.find(v => variantId(v) === highlighted);
  const colors = new Map(variants.map((v, i) => [variantId(v), traceColors[i % traceColors.length]]));
  const running = status === 'running';
  const active = (v: PaperVariant) => missingFunding || (running && v.position !== 0 && !fresh) ? null : v.netUsd;
  const traces = variants.map(v => ({
    id: variantId(v), label: v.name, market,
    curve: lastBookAt === null || !v.curve?.length ? [] : [...v.curve, v.closedNetUsd],
  }));
  const closed = variants.reduce((total, v) => total + v.closed, 0);
  function cohortRank(row: PaperVariant) {
    const controlId = row.experiment?.controlId ?? row.id;
    const peers = variants.filter(v => controlId && (v.id === controlId || v.experiment?.controlId === controlId)
      && v.experiment?.markedAt === row.experiment?.markedAt && v.fills > 0 && active(v) !== null);
    const value = active(row);
    if (peers.length < 2 || !peers.includes(row) || value === null) return null;
    return 1 + peers.filter(peer => active(peer)! > value).length;
  }
  const title = selected ? selected.name : 'All strategies';
  return <section className="workspace-comparison" aria-label="Paper strategy comparison">
    <header className="paper-strip">
      <span className="paper-status" data-running={running}>{running ? 'Paper running' : status === 'stopped' ? 'Paper stopped' : 'Run interrupted'}</span>
      <span>{variants.length} {variants.length === 1 ? 'strategy' : 'strategies'}</span>
      <span>{variants.filter(v => v.position !== 0).length} open positions</span>
      <span>{closed} closed {closed === 1 ? 'trade' : 'trades'}</span>
      <time className="paper-last" title={new Date(lockedAt).toLocaleString()}>{lastBookAt ? 'Last book ' + time(lastBookAt) : 'Awaiting first book'}</time>
      {stopButton}
    </header>
    <div className="paper-stage">
      <div className="paper-chart">
        <header><div><span className="paper-label">Realized paper P&amp;L</span><h3>{title}</h3></div>
          {selection && <button type="button" onClick={() => { select(''); setHover(''); }}>Show all</button>}</header>
        <PerformancePlot runs={traces} highlighted={highlighted} colors={colors} />
        <div className="paper-chart-key" role="group" aria-label="Highlight a strategy">{variants.map(v => {
          const id = variantId(v);
          return <button key={id} type="button" aria-pressed={selection === id}
            onMouseEnter={() => setHover(id)} onMouseLeave={() => setHover('')}
            onClick={() => { select(selection === id ? '' : id); setHover(''); }}>
            <i style={{ background: colors.get(id) }} />{v.name}
          </button>;
        })}</div>
      </div>
      {children}
    </div>
    <div className="paper-positions" role="region" aria-label="Strategy results" tabIndex={0}>
      <h3>Paper positions</h3>
      <table><caption>Strategy results</caption><thead><tr>{['Strategy', 'Rank', 'Position', 'Closed trades', 'Fees', 'Funding', 'Net P&L', 'Vs. control', 'Arena'].map(t => <th scope="col" key={t}>{t}</th>)}</tr></thead>
        <tbody>{variants.map(v => {
          const control = variants.find(c => c.id && c.id === v.experiment?.controlId);
          const value = active(v);
          const base = control ? active(control) : null;
          const comparable = control && control.fills && v.fills && control.experiment?.markedAt === v.experiment?.markedAt;
          return <tr key={variantId(v)}><th scope="row">{v.name}<small>{v.experiment?.role ?? 'Strategy'}</small></th><td>{cohortRank(v) ?? 'Pending'}</td><td>{v.position === 0 ? 'Flat' : (v.position > 0 ? 'Long ' : 'Short ') + size.format(Math.abs(v.position)) + ' ' + market.replace(/-PERP$/, '')}</td>
            <td>{v.closed}</td><td>{fmt(v.feesUsd)}</td><td>{missingFunding ? 'Pending' : fmt(v.fundingUsd)}</td>
            <td>{fmt(value)}</td><td>{v.experiment?.role === 'Control' ? 'Control' : comparable && value !== null && base !== null ? fmt(value - base) : control ? 'Pending' : 'N/A'}</td><td>{publicationAction(v)}</td></tr>;
        })}</tbody></table>
    </div>
    {missingFunding > 0 && <p>{missingFunding} funding {missingFunding === 1 ? 'settlement' : 'settlements'} pending.</p>}
  </section>;
}
