'use client';
import CoinGeckoSource from '../coingecko-source';
import { useState } from 'react';
import { labMetrics, type TerminalSignalValues } from '@market-reps/arena-contract';
import type { PhoenixSignalGraph, SignalNode } from '@market-reps/execution/phoenix';

type Props = {
  graph: PhoenixSignalGraph;
  names: { reference: string; name: string }[];
  values?: TerminalSignalValues;
  previous?: TerminalSignalValues;
  hash?: string;
  model?: string;
  selection?: string;
  actions?: Record<string, string>;
  onCompare?: (reference: string) => void;
  timeline?: {
    points: { at: number; values?: TerminalSignalValues }[];
    index: number;
    go: (index: number) => void;
  };
  splitTitle?: string;
  findSplit?: (a: string, b: string) => (() => void) | undefined;
};
export function dependencies(n: SignalNode) {
  return n.op === 'all'
    ? n.inputs
    : n.op === 'threshold'
      ? [n.input]
      : n.op === 'change-bps'
        ? [n.value, n.reference]
        : [];
}
export function label(n: SignalNode) {
  switch (n.op) {
    case 'bid-depth-share-pct':
      return 'Top-five bid share';
    case 'spread-from-bid-bps':
      return 'Spread from bid';
    case 'threshold':
      return (n.operator === 'gte' ? '≥ ' : '≤ ') + n.threshold;
    case 'all':
      return 'All rules';
    case 'recorded-metric':
      return labMetrics[n.metric].name + (n.lookbackMs ? ' · ' + n.lookbackMs / 1000 + 's' : '');
    case 'midpoint-return-bps':
      return 'Midpoint return · ' + n.lookbackMs / 1000 + 's';
    case 'midpoint-lots':
      return 'Midpoint lots · ' + n.agoMs / 1000 + 's ago';
    case 'prior-high-breakout-15m':
      return '15m high breakout';
    case 'change-bps':
      return n.id.replaceAll('-', ' ');
    case 'price-for-size-usd':
      return n.side + ' · ' + n.baseLots + ' lots';
    default:
      return n.op.replaceAll('-', ' ');
  }
}
export function unit(n: SignalNode) {
  if (n.op === 'recorded-metric') return labMetrics[n.metric].unit;
  if (n.op === 'bid-depth-share-pct' || n.op === 'base-flow-buy-share-20s') return '%';
  if (n.op.endsWith('-bps')) return 'bps';
  if (n.op === 'price-for-size-usd') return 'USD';
  return '';
}
export function display(value: TerminalSignalValues[string] | undefined, u = '') {
  if (value === undefined) return 'Not saved';
  if (value === null) return 'Unavailable';
  if (typeof value === 'boolean') return value ? 'Pass' : 'Block';
  return Number(value.toFixed(4)) + (u === '%' ? u : u ? ' ' + u : '');
}
export default function SignalGraph({
  graph,
  names,
  values,
  previous,
  hash,
  model,
  selection,
  actions,
  onCompare,
  timeline,
  splitTitle,
  findSplit,
}: Props) {
  const [ref, select] = useState('');
  const [tab, setTab] = useState<'Graph' | 'Rules' | 'Values'>('Graph');
  const [selected, pick] = useState('');
  const [base, ...others] = graph.outputs;
  if (!base) return null;
  const challenger =
    others.find((o) => o.reference === (onCompare ? names[Number(selection)]?.reference : ref)) ?? others[0];
  const outputs = challenger ? [base, challenger] : [base];
  const name = (id: string) => names.find((n) => n.reference === id)?.name ?? id;
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const relevant = new Set<string>();
  function visit(id: string) {
    const n = nodes.get(id);
    if (!n || relevant.has(id)) return;
    relevant.add(id);
    dependencies(n).forEach(visit);
  }
  function gates(id: string): SignalNode[] {
    const n = nodes.get(id);
    if (!n) return [];
    return n.op === 'all' ? n.inputs.flatMap(gates) : [n];
  }
  outputs.forEach((o) => visit(o.entry));
  const split = challenger && findSplit?.(base.entry, challenger.entry);
  const paths = outputs.map((o) => gates(o.entry));
  const input = (n: SignalNode) => (n.op === 'threshold' ? n.input : n.id);
  const rows = [...new Set(paths.flat().map(input))];
  function result(id: string) {
    if (values?.[id] === undefined) return null;
    return (
      <b className="sg-result" data-pass={values[id] ?? 'unknown'}>
        {display(values[id])}
      </b>
    );
  }
  const visible = graph.nodes.filter((n) => relevant.has(n.id));
  const changed = (id: string) =>
    previous?.[id] !== undefined && values?.[id] !== undefined && previous[id] !== values[id];
  const reason = (path: SignalNode[]) => {
    const problems = path.filter((g) => values?.[g.id] !== true);
    if (!values) return 'No node readings on this packet';
    if (!path.some((g) => values[g.id] !== undefined)) {
      const saved = path.flatMap((g) => {
        const n = nodes.get(input(g))!;
        const v = values[n.id];
        if (typeof v !== 'number' || g.op !== 'threshold') return [];
        return [
          label(n) +
            ' ' +
            display(v, unit(n)) +
            ' · Rule ' +
            label(g) +
            (unit(n) === '%' ? '' : ' ') +
            unit(n),
        ];
      });
      return saved.join(' · ') || 'No gate readings saved';
    }
    if (!problems.length) return 'All entry rules passed';
    return problems
      .map((g) => {
        const n = nodes.get(input(g))!;
        const v = values[n.id];
        if (v == null || values[g.id] == null) return label(n) + ' unavailable';
        if (g.op !== 'threshold' || typeof v !== 'number') return label(g) + ' failed';
        const u = unit(n);
        return (
          label(n) +
          ' ' +
          display(v, u) +
          (g.operator === 'gte' ? ' below ' : ' above ') +
          display(g.threshold, u)
        );
      })
      .join(' · ');
  };
  const active =
    visible.find((n) => n.id === selected) ??
    paths.flat().find((n) => values?.[n.id] === false) ??
    paths.flat().find((n) => changed(n.id)) ??
    paths.flat().find((n) => typeof values?.[input(n)] === 'number') ??
    paths[0][0];
  return (
    <section className="sg-view" aria-label="Signal graph">
      <div className="md-bar">
        <strong>Signal graph</strong>
        <span>{model ?? (values ? 'Worker readings' : 'Rule structure')}</span>
        {findSplit && (
          <button
            disabled={!split}
            title={split ? (splitTitle ?? 'Pin the latest disagreement') : 'No disagreement in this window'}
            onClick={split}
          >
            {splitTitle ?? 'Find disagreement'}
          </button>
        )}
      </div>
      <div className="sg-verdicts">
        {outputs.map((o, i) => (
          <div key={o.reference}>
            <div>
              {i === 1 && others.length > 1 ? (
                <select
                  aria-label="Compare strategy"
                  value={o.reference}
                  onChange={(e) => {
                    select(e.target.value);
                    onCompare?.(e.target.value);
                    pick('');
                  }}
                >
                  {others.map((option) => (
                    <option key={option.reference} value={option.reference}>
                      {name(option.reference)}
                    </option>
                  ))}
                </select>
              ) : (
                <strong>{name(o.reference)}</strong>
              )}
              {result(o.entry)}
            </div>
            {actions?.[o.reference] && <b>{actions[o.reference]}</b>}
            <span>{reason(paths[i])}</span>
          </div>
        ))}
      </div>
      <div className="sg-tabs" role="group" aria-label="Signal view">
        {(['Graph', 'Rules', 'Values'] as const).map((t) => (
          <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
        {previous && values && <span>{visible.filter((n) => changed(n.id)).length} changed</span>}
      </div>
      {tab === 'Rules' && (
        <div className="sg-scroll">
          <div className="sg-flow" data-single={!challenger}>
            <div className="sg-row sg-head">
              <span>Input</span>
              <span>Observed</span>
              <strong title={name(base.reference)}>{name(base.reference)}</strong>
              {challenger && <strong>{name(challenger.reference)}</strong>}
            </div>
            {rows.map((id) => {
              const n = nodes.get(id)!;
              return (
                <div className="sg-row" key={id}>
                  <span title={id}>{label(n)}</span>
                  <strong title={String(values?.[id] ?? '')}>
                    {values ? display(values[id], unit(n)) : '–'}
                  </strong>
                  {paths.map((path, i) => {
                    const rules = path.filter((g) => input(g) === id);
                    return (
                      <div className="sg-branch" key={outputs[i].reference}>
                        {rules.length
                          ? rules.map((g) => (
                              <div key={g.id}>
                                {g.op === 'threshold' && (
                                  <span>
                                    {label(g)}
                                    {unit(n) === '%' ? '%' : ' ' + unit(n)}
                                  </span>
                                )}
                                {result(g.id)}
                              </div>
                            ))
                          : 'No rule'}
                      </div>
                    );
                  })}
                </div>
              );
            })}
            {values && (
              <div className="sg-row sg-out">
                <strong>Entry signal</strong>
                <span />
                {outputs.map((o) => (
                  <div key={o.reference}>{result(o.entry)}</div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
      {tab === 'Graph' && (
        <DependencyMap
          nodes={visible}
          values={values}
          previous={previous}
          active={active}
          pick={pick}
          timeline={timeline}
          changed={changed}
          outputs={outputs.map((o) => ({ entry: o.entry, name: name(o.reference) }))}
        />
      )}
      {tab === 'Values' && (
        <div className="sg-raw">
          <div className="sg-version">
            {graph.version} {hash && ' · SHA-256 ' + hash}
          </div>
          <div className="sg-scroll">
            <table>
              <thead>
                <tr>
                  <th>Node</th>
                  <th>Operation</th>
                  <th>Depends on</th>
                  {previous && <th>Previous</th>}
                  {values && <th>Selected</th>}
                </tr>
              </thead>
              <tbody>
                {graph.nodes
                  .filter((n) => relevant.has(n.id))
                  .map((n) => (
                    <tr key={n.id}>
                      <td>{n.id}</td>
                      <td>{label(n)}</td>
                      <td>{dependencies(n).join(', ') || 'Source'}</td>
                      {previous && <td>{display(previous[n.id], unit(n))}</td>}
                      {values && (
                        <td data-changed={changed(n.id)} title={String(values[n.id] ?? '')}>
                          {display(values[n.id], unit(n))}
                        </td>
                      )}
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

// Nodes are topologically ordered in a compiled graph. Lay out each shared
// observation once and connect it to every gate that consumes it.
function DependencyMap({
  nodes,
  values,
  previous,
  outputs,
  active,
  pick,
  timeline,
  changed,
}: {
  active: SignalNode;
  pick: (id: string) => void;
  timeline: Props['timeline'];
  changed: (id: string) => boolean;
  nodes: SignalNode[];
  values?: TerminalSignalValues;
  previous?: TerminalSignalValues;
  outputs: { entry: string; name: string }[];
}) {
  const columns: SignalNode[][] = [];
  const depth = new Map<string, number>();
  for (const n of nodes) {
    const x = Math.max(0, ...dependencies(n).map((id) => 1 + (depth.get(id) ?? 0)));
    depth.set(n.id, x);
    (columns[x] ??= []).push(n);
  }
  const height = Math.max(...columns.map((c) => c.length)) * 72;
  const width = columns.length * 178 - 34;
  const positions = new Map<string, { x: number; y: number }>();
  columns.forEach((c, i) =>
    c.forEach((n, j) => positions.set(n.id, { x: i * 178, y: (height * (j + 0.5)) / c.length })),
  );

  const highlight = new Set<string>();
  function upstream(id: string) {
    if (highlight.has(id)) return;
    highlight.add(id);
    const n = nodes.find((n) => n.id === id);
    if (n) dependencies(n).forEach(upstream);
  }
  upstream(active.id);
  const downstream = new Set([active.id]);
  for (const n of nodes) if (dependencies(n).some((id) => downstream.has(id))) downstream.add(n.id);
  const source = active.op === 'threshold' ? nodes.find((n) => n.id === active.input)! : active;
  const raw = values?.[source.id];
  const limit = active.op === 'threshold' ? active.threshold : undefined;
  const thresholds = nodes.filter((n) => n.op === 'threshold' && n.input === source.id);
  const sourceName =
    source.op === 'recorded-metric'
      ? labMetrics[source.metric].source
      : source.op === 'base-flow-buy-share-20s'
        ? 'Phoenix fills'
        : source.op === 'all'
          ? 'Entry rules'
          : 'Phoenix book';
  const meaning =
    source.op === 'recorded-metric'
      ? labMetrics[source.metric].meaning
      : source.op === 'bid-depth-share-pct'
        ? labMetrics.bid_depth_share_pct.meaning
        : source.op === 'prior-high-breakout-15m'
          ? 'The midpoint must exceed the highest midpoint of the previous 15 complete one-minute bars.'
          : source.op === 'spread-from-bid-bps'
            ? 'Best ask minus best bid, divided by the best bid and expressed in basis points.'
            : source.op === 'midpoint-return-bps'
              ? labMetrics.mid_return_bps.meaning
              : undefined;
  return (
    <div className="sg-diagram">
      <div className="sg-scroll">
        <div className="sg-map" style={{ maxWidth: width, minWidth: columns.length * 124 - 24, height }}>
          <svg
            width="100%"
            height={height}
            viewBox={` 0 0 ${width} ${height}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {nodes.flatMap((n) =>
              dependencies(n).map((id) => {
                const p = positions.get(id)!,
                  q = positions.get(n.id)!;
                return (
                  <path
                    key={id + '-' + n.id}
                    d={
                      'M ' +
                      (p.x + 144) +
                      ' ' +
                      p.y +
                      ' C ' +
                      (p.x + 164) +
                      ' ' +
                      p.y +
                      ' ' +
                      (q.x - 20) +
                      ' ' +
                      q.y +
                      ' ' +
                      q.x +
                      ' ' +
                      q.y
                    }
                    fill="none"
                    stroke={
                      values?.[n.id] === false
                        ? 'var(--sell)'
                        : values?.[n.id] === true
                          ? 'var(--buy)'
                          : 'var(--muted)'
                    }
                    strokeWidth={1.5}
                    opacity={highlight.has(n.id) || downstream.has(id) ? 1 : 0.35}
                  />
                );
              }),
            )}
          </svg>
          {nodes.map((n) => {
            const p = positions.get(n.id)!;
            const out = outputs
              .filter((o) => o.entry === n.id)
              .map((o) => o.name)
              .join(' · ');
            const dep = nodes.find((d) => n.op === 'threshold' && n.input === d.id);
            return (
              <button
                key={n.id}
                style={{ left: (p.x / width) * 100 + '%', width: (144 / width) * 100 + '%', top: p.y - 30 }}
                title={(out || label(n)) + ' · ' + n.id}
                aria-pressed={active === n}
                data-changed={changed(n.id)}
                data-fade={!highlight.has(n.id) && !downstream.has(n.id)}
                onClick={() => pick(n.id)}
              >
                <span>{out || label(n) + (dep ? ' ' + unit(dep) : '')}</span>
                <strong data-value={values?.[n.id]}>
                  {dep && out ? label(n) + ' ' + unit(dep) + ' · ' : ''}
                  {values ? display(values[n.id], unit(n)) : 'Not saved'}
                </strong>
              </button>
            );
          })}
        </div>
      </div>
      <div className="sg-selection">
        <div>
          <strong>{label(source)}</strong> <span><CoinGeckoSource source={sourceName} /></span>
        </div>
        <div>
          {previous && <span>Previous {display(previous[source.id], unit(source))} → </span>}
          <b title={String(raw ?? '')}>{display(raw, unit(source))}</b>
          {limit != null && typeof raw === 'number' && (
            <span>
              {' '}
              · {display(Math.abs(raw - limit), unit(source) === '%' ? 'pp' : unit(source))}{' '}
              {raw === limit ? 'from' : raw > limit ? 'above' : 'below'} {display(limit, unit(source))}
            </span>
          )}
        </div>
        {meaning && <span>{meaning}</span>}
        {source.op === 'all' && (
          <span>
            {source.inputs
              .map((id) => label(nodes.find((n) => n.id === id)!) + ' ' + display(values?.[id]))
              .join(' · ')}
          </span>
        )}
        {timeline && (
          <SignalHistory
            {...timeline}
            source={source}
            limits={thresholds.flatMap((n) => (n.op === 'threshold' ? [n.threshold] : []))}
          />
        )}
      </div>
    </div>
  );
}

function SignalHistory({
  points,
  index,
  go,
  source,
  limits,
}: NonNullable<Props['timeline']> & { source: SignalNode; limits: number[] }) {
  const [hover, preview] = useState<number>();
  const series = points.map((p) => p.values?.[source.id]);
  const numbers = series.filter((v): v is number => typeof v === 'number');
  if (numbers.length < 2 || !points[index]) return null;
  const low = Math.min(...numbers, ...limits),
    high = Math.max(...numbers, ...limits);
  const y = (v: number) => (high === low ? 25 : 45 - (40 * (v - low)) / (high - low));
  const x = (i: number) => (i / (points.length - 1)) * 1000;
  const idx = hover != null && points[hover] ? hover : index;
  const target = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return Math.max(
      0,
      Math.min(points.length - 1, Math.round(((e.clientX - box.left) / box.width) * (points.length - 1))),
    );
  };
  return (
    <div className="sg-history">
      <div
        role="slider"
        tabIndex={0}
        aria-label={'Inspect ' + label(source)}
        aria-valuemin={0}
        aria-valuemax={points.length - 1}
        aria-valuenow={index}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.stopPropagation();
            e.preventDefault();
            const i = index + (e.key === 'ArrowLeft' ? -1 : 1);
            if (points[i]) go(i);
          }
        }}
        onPointerMove={(e) => preview(target(e))}
        onPointerLeave={() => preview(undefined)}
        onPointerDown={(e) => go(target(e))}
      >
        <svg viewBox="0 0 1000 50" preserveAspectRatio="none" aria-hidden="true">
          {[...new Set(limits)].map((l) => (
            <line key={l} x1="0" x2="1000" y1={y(l)} y2={y(l)} strokeDasharray="4 4" />
          ))}
          <path
            d={series
              .map((v, i) =>
                typeof v === 'number'
                  ? (typeof series[i - 1] === 'number' ? 'L' : 'M') + x(i) + ' ' + y(v)
                  : '',
              )
              .join(' ')}
          />
          <line x1={x(idx)} x2={x(idx)} y1={0} y2={50} />
        </svg>
      </div>
      <span>
        {points.length} samples · {new Date(points[idx].at).toISOString().slice(11, 23)} UTC ·{' '}
        {display(series[idx], unit(source))}
      </span>
    </div>
  );
}
