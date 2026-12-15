'use client';
import { useLayoutEffect, useState } from 'react';
import { Icon, money, pct, funding, usd, oi, time } from './market-picker';
import type { Widgets, Cursor } from './market-desk';
import SignalGraph from './signal-graph';
import { Ladder, TradeTape, VenueContext, mid, price, useSamples, type Sample } from './market-widgets';
export type { Sample } from './market-widgets';

const stamp = (at: number) => new Date(at).toISOString().slice(11, 23);
const names = [60, 55, 65].map((t) => ({ reference: 'draft:bid-share-' + t, name: t + '% bid share' }));

type Props = {
  market: string;
  name?: string;
  widgets: Widgets;
  register: (market: string, frames?: Sample[]) => void;
  cursor?: Cursor;
  freeze: (source: string, index: number) => void;
  resume: () => void;
  pick: () => void;
  close?: () => void;
  focus?: () => void;
  expanded: boolean;
};
export default function MarketViewer(props: Props) {
  return (
    <section className="md-view" aria-label={props.market + ' market'}>
      <Viewer key={props.market} {...props} />
    </section>
  );
}
function Viewer({
  market,
  name,
  widgets,
  register,
  cursor,
  freeze,
  resume,
  pick,
  close,
  focus,
  expanded,
}: Props) {
  const { samples: recent, message } = useSamples(market);
  useLayoutEffect(() => register(market, recent), [register, market, recent]);
  useLayoutEffect(() => () => register(market), [register, market]);
  const samples = cursor ? (cursor.frames.get(market) ?? []) : recent;
  let index = samples.length - 1;
  if (cursor) {
    if (cursor.source === market) index = cursor.index;
    else {
      while (index >= 0 && samples[index].quote.at > cursor.at) index--;
      if (index >= 0 && cursor.at - samples[index].quote.at > 5000) index = -1;
    }
  }
  const sample = samples[index],
    q = sample?.quote,
    t = sample?.ticker;
  function select(i: number) {
    if (samples[i]) freeze(market, i);
  }
  function disagreement(a: string, b: string) {
    for (let i = index; i >= 0; i--) {
      const { values } = samples[i].signal;
      if (typeof values[a] === 'boolean' && typeof values[b] === 'boolean' && values[a] !== values[b])
        return () => select(i);
    }
  }
  const base = market.slice(0, -5);
  return (
    <>
      <div className="md-bar mk-symbol">
        <button onClick={pick} title="Search markets (⌘ K)" aria-label={'Change market ' + market}>
          {market}
          <Icon path="M6 9l6 6 6-6" size={14} />
        </button>
        <span>{name ?? 'Phoenix'}</span>
        <span className="md-status" data-live={!!q && !cursor}>
          {cursor ? 'Pinned' : q ? 'Live' : 'Connecting'}
        </span>
        <div className="mk-spacer" />
        {focus && (
          <button aria-label={expanded ? 'Show all markets' : 'Focus ' + market} onClick={focus}>
            <Icon
              path={
                expanded ? 'M3 9h6V3M15 3v6h6M3 15h6v6M15 21v-6h6' : 'M3 9V3h6M15 3h6v6M3 15v6h6M15 21h6v-6'
              }
            />
          </button>
        )}
        {close && (
          <button aria-label={'Remove ' + market} onClick={close}>
            <Icon path="M6 6l12 12M6 18L18 6" />
          </button>
        )}
      </div>
      {t && (
        <div className="mk-metrics" title={'Phoenix · ' + time(t.at) + ' UTC'}>
          <div>
            Mark price<b>{money.format(t.mark)}</b>
          </div>
          <div>
            24h change<b data-tone={Math.sign(t.changePct ?? 0)}>{pct(t.changePct)}</b>
          </div>
          <div>
            Oracle<b>{t.oracle ? money.format(t.oracle) : '–'}</b>
          </div>
          <div>
            24h volume<b>{usd(t.volumeUsd)}</b>
          </div>
          <div>
            Open interest<b>{usd(oi(t))}</b>
          </div>
          <div>
            Funding / 1h<b>{funding(t.fundingRate)}</b>
          </div>
          <div>
            Stats · UTC<b>{time(t.at)}</b>
          </div>
        </div>
      )}
      {!q ? (
        <div role="status" className="md-empty">
          {cursor ? 'No matching book at ' + stamp(cursor.at) + ' UTC' : message}
        </div>
      ) : (
        <>
          <div className="md-grid" data-depth={widgets.depth} data-trades={widgets.trades}>
            <section className="md-plot">
              <div className="md-bar">
                <strong>Midpoint</strong>
                <span>USD</span>
                <time>{stamp(q.at)} UTC</time>
              </div>
              <div className="md-value">{price.format(mid(sample))}</div>
              <Chart samples={samples} index={index} select={select} />
              <div className="md-steps">
                <button aria-label="Previous book" disabled={index <= 0} onClick={() => select(index - 1)}>
                  ‹
                </button>
                <input
                  type="range"
                  aria-label="Inspect quote"
                  min={0}
                  max={samples.length - 1}
                  value={index}
                  onChange={(e) => select(Number(e.target.value))}
                />
                <button
                  aria-label="Next book"
                  disabled={index >= samples.length - 1}
                  onClick={() => select(index + 1)}
                >
                  ›
                </button>
                {!close && (
                  <button onClick={() => (cursor ? resume() : select(index))}>
                    {cursor ? 'Go live' : 'Freeze'}
                  </button>
                )}
              </div>
            </section>
            {widgets.depth && <Ladder quote={q} base={base} />}
            {widgets.trades && <TradeTape sample={sample} base={base} />}
          </div>
          <div className="md-meta">
            <span>
              {new Date(q.at).toISOString().slice(0, 10)} · {stamp(q.at)} UTC
            </span>
            <span>
              Slot {q.slot}
              {q.slotIndex != null ? '.' + q.slotIndex : ''}
            </span>
            <span>{sample.packet != null ? 'Worker packet ' + sample.packet : 'Viewer feed'}</span>
            <span>{q.transport === 'http' ? 'HTTP snapshot' : 'WebSocket'}</span>
            {cursor && message && <span>{message}</span>}
          </div>
          <div className="mk-extra" data-pair={widgets.context && widgets.signals}>
            {widgets.signals && (
              <SignalGraph
                graph={sample.signal.graph}
                names={names}
                values={sample.signal.values}
                previous={samples[index - 1]?.signal.values}
                hash={sample.signal.hash}
                model="Bid support · Public example"
                timeline={{
                  points: samples.map((s) => ({ at: s.quote.at, values: s.signal.values })),
                  index,
                  go: select,
                }}
                findSplit={disagreement}
              />
            )}
            {widgets.context && <VenueContext sample={sample} />}
          </div>
        </>
      )}
    </>
  );
}

function Chart({
  samples,
  index,
  select,
}: {
  samples: Sample[];
  index: number;
  select: (i: number) => void;
}) {
  const low = Math.min(...samples.map(mid)),
    high = Math.max(...samples.map(mid));
  const first = samples[0].quote.at,
    last = samples[samples.length - 1].quote.at;
  const x = (s: Sample, i: number) =>
    first === last ? i / Math.max(1, samples.length - 1) : (s.quote.at - first) / (last - first);
  const y = (s: Sample) => (low === high ? 50 : 90 - (80 * (mid(s) - low)) / (high - low));
  return (
    <div className="md-chart">
      <div
        className="md-trace"
        onPointerDown={(e) => {
          const rect = e.currentTarget.getBoundingClientRect(),
            ratio = (e.clientX - rect.left) / rect.width;
          let best = 0;
          samples.forEach((s, i) => {
            if (Math.abs(x(s, i) - ratio) < Math.abs(x(samples[best], best) - ratio)) best = i;
          });
          select(best);
        }}
      >
        <svg
          role="img"
          aria-label="Phoenix midpoint by receipt time"
          viewBox="0 0 1000 100"
          preserveAspectRatio="none"
        >
          <polyline
            points={samples.map((s, i) => 1000 * x(s, i) + ',' + y(s)).join(' ')}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <i style={{ left: x(samples[index], index) * 100 + '%' }}>
          <b style={{ top: y(samples[index]) + '%' }} />
        </i>
        <span>{stamp(first)}</span>
        <span>{stamp(last)}</span>
      </div>
      <aside>
        <span>{price.format(high)}</span>
        {high !== low && <span>{price.format(low)}</span>}
      </aside>
    </div>
  );
}
