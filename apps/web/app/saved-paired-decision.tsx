'use client';

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { decisionsDiverge, labVariantRef, remainingLabExposure } from '@market-reps/arena-contract';
import type { LabReport, PairedDecision as Pair, ThesisVariant } from '@market-reps/arena-contract';
import DecisionTraceViewer from './decision-trace';
import PairedDecision from './paired-decision';

export default function SavedPairedDecision({ report, variants, endpoint, token, roundId, notionalUsd, index, selectWindow, action }: {
  report: LabReport;
  variants: ThesisVariant[];
  endpoint: string;
  token: string;
  roundId?: string;
  notionalUsd: number;
  index: number;
  selectWindow: (index: number) => void;
  action?: ReactNode;
}) {
  const [left, setLeft] = useState(0);
  const [traceSide, setTraceSide] = useState(0);
  const [right, setRight] = useState(1);
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<{ url: string; pair?: Pair; error?: string }>();
  const window = report.windows[index];
  const baseline = variants[left] && labVariantRef(variants[left].draft);
  const challenger = variants[right] && labVariantRef(variants[right].draft);
  const path = window && baseline && challenger ? `${endpoint}/paired-decision?` + new URLSearchParams({
    commitment: report.commitment, windowStartAt: String(window.startAt), baseline, challenger, ...(roundId && { roundId }),
  }) : undefined;

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    fetch(path, { headers: { Authorization: 'Bearer ' + token }, signal: controller.signal })
      .then(async response => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || 'The paired evidence is unavailable.');
        if (!controller.signal.aborted) setState({ url: path, pair: body });
      }).catch(error => {
        if (!controller.signal.aborted) setState({ url: path, error: error instanceof Error ? error.message : 'The paired evidence could not load.' });
      });
    return () => controller.abort();
  }, [path, retry, token]);

  if (!path) return null;
  const current = state?.url === path ? state : undefined;
  const divergences = report.windows.map((item, index) => ({ item, index })).filter(({ item }) =>
    item.decisions[left] && item.decisions[right] && decisionsDiverge(item.decisions[left], item.decisions[right]));
  const hasExposure = (item: LabReport['windows'][number]) =>
    [item.decisions[left], item.decisions[right]].some(decision => decision && remainingLabExposure(decision) > 0);

  return <section aria-label="Compare saved decisions">
    <div className="saved-pair-controls">
      <label>Baseline (v0)<select value={left} onChange={event => setLeft(Number(event.target.value))}>
        {variants.map((variant, position) => <option key={labVariantRef(variant.draft)} value={position} disabled={position === right}>{variant.name}</option>)}
      </select></label>
      <label>Challenger (v1)<select value={right} onChange={event => setRight(Number(event.target.value))}>
        {variants.map((variant, position) => <option key={labVariantRef(variant.draft)} value={position} disabled={position === left}>{variant.name}</option>)}
      </select></label>
        <label>Replay window<select value={index} onChange={event => selectWindow(Number(event.target.value))}>
          {report.windows.map((item, position) => <option key={item.startAt} value={position}>Window {position + 1}
            {hasExposure(item) ? ' · Exit left exposure' : item.comparable ? '' : ' · Outside paired P&L'}</option>)}
        </select></label>
    </div>
    {divergences.length > 0 && <div className="saved-pair-divergences" role="group" aria-label="Divergent windows">
      {divergences.map(({ item, index: position }) => <button type="button" key={item.startAt} aria-pressed={position === index}
        onClick={() => selectWindow(position)}>{hasExposure(item) ? 'Exit left exposure' : 'Divergence'} · {position + 1}</button>)}
    </div>}
    {current?.pair ? <PairedDecision pair={current.pair} context={report.context} notionalUsd={notionalUsd} action={action}
      instrument={{ symbol: report.market, venue: 'Phoenix', base: report.market.split('-')[0], quote: 'USD' }} /> : current?.error ?
      <div className="thesis-window"><p role="alert">{current.error}</p><button className="button" type="button" onClick={() => {
        setState(undefined);
        setRetry(count => count + 1);
      }}>Retry paired evidence</button></div> : <p role="status" className="thesis-note">Loading paired evidence…</p>}
    {roundId && current?.pair && (() => {
      const sides = current.pair.sides.filter(side => side.variant.draft.kind === 'momentum');
      const side = sides[traceSide] ?? sides[0];
      if (!side) return null;
      const tracePath = endpoint + '/rounds/' + encodeURIComponent(roundId) + '/decision-trace?' +
        new URLSearchParams({ reference: labVariantRef(side.variant.draft), commitment: report.commitment, windowStartAt: String(window.startAt) });
      return <div className="saved-trace">
        <label>Trace strategy <select value={sides.indexOf(side)} onChange={event => setTraceSide(Number(event.target.value))}>
          {sides.map((item, i) => <option key={labVariantRef(item.variant.draft)} value={i}>{item.variant.name}</option>)}</select></label>
        <DecisionTraceViewer key={tracePath} path={tracePath} token={token} anchor={side.decisionSignal?.at ?? current.pair.at ?? undefined} />
      </div>;
    })()}
  </section>;
}
