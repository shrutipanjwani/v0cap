'use client';

import CoinGeckoSource from './coingecko-source';
import { useState, type FormEvent } from 'react';
import BtcComparison,{type BtcRow} from './btc-comparison';
import { btcSettings, dispersionDemo } from '@market-reps/arena-contract';
import AgentEntry from './agent-entry';
import { requestArena } from './arena-api';
import type { PaperVariant } from './continuous-paper';
import SwitchingFigure from './switching-figure';
import ExperimentTrace, { strategyColor } from './experiment-trace';
import { useExperimentSimulation, sessionHeaders } from './use-experiment-simulation';
import { useRunPublications } from './run-publications';
import WalletAccess from './wallet-access';
import './dispersion-arena.css';

type Props = {workspace?:string; run?:string; sequence?:string; selection?:string; limits?:string; terminal?:boolean; market?:string};
const money = new Intl.NumberFormat('en-US', {style:'currency', currency:'USD'});
const usd = (n:number|null) => n === null ? 'Pending' : money.format(n);
const delta = (n:number|null) => (n !== null && n > 0 ? '+' : '') + usd(n);

function ShareVariant({workspace,variantId}:{workspace:string;variantId:string}) {
  const visibility=useRunPublications('/api/theses/'+encodeURIComponent(workspace)+'/publications','wallet-session',variantId);
  const row=visibility.rows.find(r=>r.id===variantId);
  return <section className="share-variant">{row ? <><strong>{row.label}</strong><p>Private lists your paper score under “Private strategy”. Public shares a forkable strategy with its name and results.</p>
    {visibility.button(row)}</> : !visibility.error && <p>Loading sharing settings…</p>}
    {visibility.error && <p role="alert">{visibility.error} <button onClick={visibility.retry}>Retry</button></p>}</section>;
}

export default function DispersionArena({workspace, run:runId, sequence, selection, limits, terminal, market}:Props) {
  const [selected, select] = useState(selection && /^\d+$/.test(selection) ? Number(selection) : -1);
  const [edited, edit] = useState(limits ?? dispersionDemo.limitsBps.join(','));
  const [newLimit, setNewLimit] = useState('');
  const [formError, setFormError] = useState('');
  const [sharing, setSharing] = useState(false);
  const [stopping, setStopping] = useState(false);
  const replay = !workspace;
  const endpoint = workspace && runId ? '/api/theses/' + encodeURIComponent(workspace) + '/continuous/' + encodeURIComponent(runId) : '';
  const {data, needsLogin, error, reload} = useExperimentSimulation(workspace, endpoint, edited, terminal ? sequence : undefined, market);
  const retry = error && <p role="alert">{error} <button onClick={reload}>Retry</button></p>;
  if (!data && needsLogin && replay) return <WalletAccess prompt={{
    title:'Sign in to try this replay', target:location.pathname + location.search,
    dismiss:() => location.replace('/strategies'),
  }}/>;
  if (!data) return <section className="experiment-shell"><h1>{needsLogin ? 'Open your private Arena' : (workspace?'Private Arena':'SOL breakout')}</h1>
    {needsLogin ? <><p>Sign in with the account that approved this workspace.</p><WalletAccess/></> : retry || <p role="status">Loading simulations…</p>}</section>;
  const {run, timeline, packet} = data;
  const summary = run.summary;
  if (!summary?.variants.length) return <section className="experiment-shell"><h1>SOL breakout</h1><p>Waiting for the first market update.</p>{retry}</section>;
  const rows = summary.variants;
  const idx = selected >= 0 && selected < rows.length ? selected : -1;
  const thresholds = run.strategies?.map(s => s.draft.conditions?.find(c => c.metric === 'cross_venue_price_dispersion_bps')?.threshold);
  const labels = rows.map((v,i) => thresholds?.[i] === undefined ? v.name : thresholds[i] + ' bps');
  const references = rows.map(v => v.reference);
  const net = (v:PaperVariant) => summary.lastBookAt === null || summary.missingFunding > 0 ||
    (v.position !== 0 && (!summary.bookAvailable || (run.status === 'running' && Date.now() - summary.lastBookAt > 1000))) ? null : v.netUsd;
  const base = net(rows[0]);
  const difference = (v:PaperVariant) => { const value = net(v); return value === null || base === null ? null : value - base; };
  const search = (i:number) => {
    const query = new URLSearchParams(workspace ? {workspace, run:runId!} : {replay:'dispersion', limits:edited});
    if (i >= 0) query.set('selection', String(i));
    return query;
  };
  const decisionHref=(seq:number)=>{
    const q=search(idx);q.set('sequence',String(seq));return '/terminal?'+q;
  };
  function choose(i:number) {
    select(i); setSharing(false); setNewLimit(''); setFormError('');
    history.replaceState(history.state, '', '/arena?' + search(i));
  }
  function changeLimit(e:FormEvent) {
    e.preventDefault();
    const values = edited.split(',').map(Number), value = Number(newLimit);
    if (!newLimit.trim() || !Number.isFinite(value) || value < 0 || value > 10000 || values.some((v,i) => i !== idx && v === value)) {
      setFormError('Choose a distinct limit between 0 and 10,000 bps.'); return;
    }
    values[idx] = value;
    const query = search(idx); query.set('limits', values.join(','));
    history.replaceState(history.state, '', '/arena?' + query);
    edit(values.join(',')); setNewLimit(''); setFormError('');
  }
  async function stop() {
    setStopping(true);
    try {
      await requestArena(endpoint.slice(0, endpoint.lastIndexOf('/')) + '/stop', {method:'POST',
        headers:{...sessionHeaders,'Content-Type':'application/json'}, body:JSON.stringify({runId})});
      reload();
    } catch (e) { setFormError(e instanceof Error ? e.message : 'Could not stop the paper run.'); }
    finally { setStopping(false); }
  }
  if (terminal) return <article className="experiment-shell exp-inspector">
    <a className="exp-link" href={'/arena?' + search(idx)}>Back to simulations</a>
    <header className="exp-heading"><div><p>{run.market} · {replay ? 'Controlled replay' : 'Private paper'}</p><h1>Decision window</h1></div></header>
    {packet ? <section className="exp-proof"><h2>{new Date(packet.at).toISOString().slice(11,23)} UTC</h2>
      {packet.changes.windows?.[0] && <p>Phoenix slot {packet.changes.windows[0].slot}</p>}
      {!replay && packet.changes.decisions.some(d => d.dispersionBps != null) && <p>Price dispersion from <CoinGeckoSource /></p>}
      <div className="exp-readings">{packet.changes.decisions.map(d => <div key={d.reference}><b>{labels[references.indexOf(d.reference)]}</b>
        <span>{d.action}</span>{typeof d.dispersionBps === 'number' && <small>{d.dispersionBps.toFixed(2)} bps observed</small>}</div>)}</div>
      {packet.changes.accounts.map((f,i) => <p key={i}>{labels[references.indexOf(f.reference)]} · {f.leg} · {f.filledBaseLots} lots filled · {usd(Number(f.feeQuoteLots)/1e6)} fee</p>)}
      {packet.changes.funding.map((f,i) => <p key={i}>{labels[references.indexOf(f.reference)]} · {usd(Number(f.paymentQuoteLots)/1e6)} funding</p>)}
    </section> : <p>No receipt at this sequence.</p>}{retry}</article>;

  if(run.btc){
    const btcRows=rows as (PaperVariant & BtcRow)[];
    const series=btcRows.map(r=>r.samples??[]);
    const chartStart=series[0][0]?.at??run.lockedAt;
    return <article className="experiment-shell arena-discover">
    <header className="exp-heading"><div><p>Private Arena · BTC-PERP</p><h1>{btcSettings[run.btc.preset].name}</h1></div>
    <span className="exp-state">{run.status==='running'?'Paper running':run.status} · {usd(run.notionalUsd)} each</span></header>
    {series.some(s=>s.length>0) && <section className="exp-card"><div className="exp-inset"><div className="exp-controls"><span>{run.btc.preset==='twap'?'Execution cost since entry':'Marked paper P&L'}</span>
      <div className="exp-tabs" role="group" aria-label="Chart strategies"><button aria-pressed={idx<0} onClick={()=>choose(-1)}>All variants</button>
      {run.btc.values.map((v,i)=><button key={v} aria-pressed={idx===i} onClick={()=>choose(i)}>{v}</button>)}</div></div>
      <ExperimentTrace decisionHref={decisionHref} timeline={{series,decisions:(summary.readings??[]).filter(d=>d.at>=chartStart)}} start={chartStart} end={summary.lastAt} selected={idx} labels={labels} references={references}/>
    </div></section>}
    <section className="race-card"><BtcComparison plan={run.btc} rows={rows as (PaperVariant & BtcRow)[]}/></section>
    {workspace && <div className="exp-tools"><label>Share a simulation <select value={idx} onChange={e=>{choose(Number(e.target.value));setSharing(true);}}>
      <option value={-1}>Choose variant</option>{rows.map((v,i)=><option key={v.reference} value={i}>{v.name}</option>)}</select></label>
      {idx>=0 && <button onClick={()=>setSharing(!sharing)}>Sharing settings</button>}</div>}
    {sharing && workspace && idx>=0 && rows[idx].id && <ShareVariant key={rows[idx].id} workspace={workspace} variantId={rows[idx].id!}/>}
    {run.status==='running' && <div className="exp-tools"><button disabled={stopping} onClick={()=>void stop()}>{stopping?'Stopping…':'Stop paper run'}</button></div>}
    {formError && <p role="alert">{formError}</p>}{retry}</article>;}
  const prompt = 'Buy SOL above its prior 15-minute high. Compare eight-venue dispersion limits of ' + thresholds?.join(', ') +
    ' bps, original first. Run all variants together with $' + run.notionalUsd + ' paper per strategy.';
  const closed = rows.map(v => v.closedNetUsd);
  const low = Math.min(...closed), high = Math.max(...closed);
  const value = idx < 0 ? low === high ? usd(low) : usd(low) + ' to ' + usd(high) : delta(difference(rows[idx]));
  return <article className="experiment-shell">
    <header className="exp-heading"><div><p>{replay ? 'Arena / Replay' : 'Private Arena'}</p><h1>SOL breakout</h1></div>
      <span className="exp-state">{replay ? 'Controlled replay' : run.status === 'running' ? 'Paper running' : run.status} · {usd(run.notionalUsd)} each</span></header>
    <section className="exp-card" aria-label="Strategy simulations"><header className="exp-card-head">
      <div className="exp-contract"><span className="exp-contract-icon"><img src="/solana-mark.svg" width="19" height="19" alt=""/></span>
        <div><h2>SOL-PERP <span> / Phoenix</span></h2><small>{idx < 0 ? rows.length + ' variants' : idx > 0 ? labels[idx] + ' vs. ' + labels[0] + ' original' : labels[0] + ' original'}</small></div></div>
      <div className="exp-amount"><strong><SwitchingFigure value={value}/></strong><small>{idx < 0 ? 'Realized P&L range' : 'Net vs. original'}</small></div></header>
      <div className="exp-inset"><div className="exp-controls"><span>Realized P&amp;L</span>
        <div className="exp-tabs" role="group" aria-label="Chart strategies">
          <button aria-pressed={idx < 0} onClick={() => choose(-1)}>All variants</button>
          {labels.map((label,i) => <button key={references[i]} aria-pressed={idx === i} onClick={() => choose(i)}>{label}</button>)}</div></div>
        {timeline ? <ExperimentTrace decisionHref={decisionHref} timeline={timeline} start={run.lockedAt} end={Math.max(run.lockedAt,summary.lastAt,timeline.decisions.at(-1)?.at ?? 0)}
          selected={idx} labels={labels} references={references}/> : <p className="exp-empty-chart" role="status">Loading chart history…</p>}
      </div>
    </section>
    <section className="exp-positions" aria-label="Variant results"><div><table><thead><tr><th>Dispersion limit</th><th>vs. original</th><th>Net P&amp;L</th><th>Closed trades</th><th>Fees</th></tr></thead>
      <tbody>{rows.map((v,i) => <tr key={v.reference} data-selected={idx === i}>
        <th scope="row"><button aria-pressed={idx === i} onClick={() => choose(i)}><i style={{background:strategyColor(i)}}/>{labels[i]}{i === 0 && <small>Original</small>}</button></th>
        <td>{i === 0 ? 'Baseline' : delta(difference(v))}</td><td>{usd(net(v))}</td><td>{v.closed}</td><td>{usd(v.feesUsd)}</td>
      </tr>)}</tbody></table></div></section>
    <div className="exp-tools">{replay && idx > 0 && <form onSubmit={changeLimit}>
      <label>Edit {labels[idx]} <input aria-label="New dispersion limit in bps" type="number" min="0" max="10000" step="any" placeholder={String(thresholds?.[idx])} value={newLimit} onChange={e => setNewLimit(e.target.value)} required/> bps</label><button>Replay change</button></form>}
      {replay && thresholds && thresholds.length === rows.length && thresholds.every(Number.isFinite) &&
        <AgentEntry key={prompt} label="Run these variations with my agent" initialIdea={prompt}
          experiment={{market:'SOL-PERP',notionalUsd:run.notionalUsd,limitsBps:thresholds}}/>}
      {!replay && idx>=0 && rows[idx].id && <button aria-expanded={sharing} onClick={()=>setSharing(!sharing)}>Share variant</button>}
      {!replay && run.status === 'running' && <button disabled={stopping} onClick={() => void stop()}>{stopping ? 'Stopping…' : 'Stop paper run'}</button>}</div>
    {sharing && workspace && idx>=0 && rows[idx].id && <ShareVariant key={rows[idx].id} workspace={workspace} variantId={rows[idx].id!}/>}
    {formError && <p role="alert">{formError}</p>}{retry}
  </article>;
}
