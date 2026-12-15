'use client';
import Link from 'next/link';
import {useMemo,useState} from 'react';
import type {ArenaSimulation} from '@market-reps/arena-contract';
import {usePublicSimulations} from './use-public-simulations';
import ArenaSolMarket from './arena-sol-market';
import {activeRun} from './simulation-landscape';

const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const percent=(n:number)=> (n>0?'+':'')+n.toFixed(2)+'%';
const number=(n:number)=>n.toLocaleString('en-US');
const paperSize=(r:ArenaSimulation)=>r.paperSizeUsd ?? r.experiment?.allocation;
function realizedReturn(r:ArenaSimulation) {
  const size=paperSize(r);
  return r.pnl!==null && size && size>0 ? 100*r.pnl/size : null;
}
function credit(r:ArenaSimulation) {
  return r.agent ? r.agent.name+' · '+r.agent.host+' · '+r.agent.trader : 'Trader attribution unavailable';
}
function line(values:number[],y:(n:number)=>number,width:number) {
  return values.map((value,i)=>(i?'L':'M')+(i/Math.max(1,values.length-1)*width).toFixed(2)+' '+y(value).toFixed(2)).join(' ');
}
function Sparkline({values}:{values:number[]}) {
  if(!values.length)return <span className="arena-muted">Pending</span>;
  const hi=Math.max(0,...values),lo=Math.min(0,...values);
  return <svg className="arena-spark" viewBox="0 0 80 22" aria-label="Realized P&L history"><path d={line(values,v=>hi===lo?11:2+18*(hi-v)/(hi-lo),80)} fill="none" stroke="currentColor"/></svg>;
}
const strokeColors=['#93b4cf','#c2a6c6','#a8bca2','#ccaf91','#b3abd2','#92bfba'];
function strokeColor(id:string){
  const hash=Array.from(id).reduce((v,c)=>(v*31+c.charCodeAt(0))>>>0,0);
  return strokeColors[hash%strokeColors.length];
}
type ChartPoint={at:number;x:number;value:number|null};
function tracePath(points:ChartPoint[], y:(value:number)=>number, marked:boolean){
  let path='', gaps='', last:ChartPoint|undefined, interrupted=false;
  for(const point of points){
    if(point.value===null){interrupted=true;continue;}
    const coord=point.x.toFixed(2)+' '+y(point.value).toFixed(2);
    const gap=last && (interrupted || (marked && point.at-last.at>15000));
    if(last && gap && point.at-last.at<=30000)gaps+='M'+last.x.toFixed(2)+' '+y(last.value!).toFixed(2)+' L'+coord;
    path+=(!last || gap?'M':'L')+coord;
    last=point;
    interrupted=false;
  }
  return {path,gaps,last};
}

function ComparisonChart({rows,focus,onSelect,unit}:{rows:ArenaSimulation[];focus?:ArenaSimulation;onSelect:(id:string)=>void;unit:'return'|'usd'|'marked'}) {
  const [inspectAt,setInspectAt]=useState<number>();
  const marked=unit==='marked';
  const end=Math.max(0,...rows.map(row=>row.equity?.at(-1)?.at??0));
  const start=Math.max(end-900_000, Math.min(end-5_000,...rows.flatMap(row=>row.equity?.[0]?[row.equity[0].at]:[])));
  const axisTime=(at:number)=>new Date(at).toISOString().slice(11,19)+' UTC';
  const series=rows.flatMap(row=>{
    const size=paperSize(row);
    if(marked){
      const points=(row.equity??[]).filter(p=>p.at>=start);
      if(!points.some(p=>p.netUsd!==null))return [];
      return [{row,points:points.map(p=>({x:1000*(p.at-start)/(end-start),at:p.at,value:p.netUsd}))}];
    }
    if(!row.curve.length || (unit==='return' && !(size && size>0)))return [];
    return [{row,points:row.curve.map((v,i)=>({x:1000*i/Math.max(1,row.curve.length-1),at:i,value:unit==='return'?100*v/size!:v}))}];
  });
  let low=0,high=0;
  for(const trace of series)for(const {value} of trace.points)if(value!==null){low=Math.min(low,value);high=Math.max(high,value);}
  const range=high-low;
  const padding=range ? range*.17 : 1;
  low-=padding;high+=padding;
  const height=184, y=(v:number)=>6+(high-v)/(high-low)*height;
  const ticks=high>0 && low<0 ? [high,0,low] : [high,(high+low)/2,low];
  const format=unit==='return'?(n:number)=>n.toFixed(Math.abs(high-low)<.1?3:2)+'%':(n:number)=>usd.format(n);
  const ordered=[...series.filter(s=>s.row.id!==focus?.id),...series.filter(s=>s.row.id===focus?.id)];
  const inspected=marked && inspectAt!==undefined && focus?.equity?.reduce<{at:number;netUsd:number|null}|undefined>((best,p)=>
    !best || Math.abs(p.at-inspectAt)<Math.abs(best.at-inspectAt)?p:best,undefined);
  return <div className="race-chart"><div className="race-scale">{ticks.map((t,i)=><span key={i} style={{top:y(t)/196*100+'%'}}>{format(t)}</span>)}</div>
    <div className="race-stage" onPointerLeave={()=>setInspectAt(undefined)}><svg onPointerMove={event=>{
      if(!marked)return;
      const box=event.currentTarget.getBoundingClientRect();
      setInspectAt(start+(end-start)*(event.clientX-box.left)/box.width);
    }} viewBox="0 0 1000 196" preserveAspectRatio="none" role="img" aria-label={series.length+(marked?' simulation histories marked at observed UTC times':' realized simulation histories, aligned from first to latest sample')}>
      {ticks.map((v,i)=><path key={i} d={'M0 '+y(v)+' H1000'} className={v===0?'race-zero':'race-grid'}/>)}
      {ordered.map(({row,points})=>{
        const {path,gaps,last}=tracePath(points,y,marked);
        const stroke=strokeColor(row.id);
        return <g key={row.id} data-focus={focus?.id===row.id}>
          <path className="race-line" d={path} style={{stroke}}/>
          {gaps && <path className="race-gap" d={gaps} style={{stroke}}><title>Time between available marks</title></path>}
          {last && <path className="race-end" d={'M'+last.x+' '+y(last.value!)+'h0.01'} style={{stroke}}/>}
          <path className="race-target" d={path} onPointerEnter={()=>onSelect(row.id)} onClick={()=>onSelect(row.id)}><title>{row.label} · {credit(row)}</title></path>
        </g>;
      })}
      {inspected && Math.abs(inspected.at-inspectAt!)<8000 && <line x1={1000*(inspected.at-start)/(end-start)} x2={1000*(inspected.at-start)/(end-start)} y1="0" y2="196" className="race-crosshair"/>}
      </svg>{inspected && Math.abs(inspected.at-inspectAt!)<8000 && <output className="race-reading">{focus?.label} · {axisTime(inspected.at)} · {inspected.netUsd===null?'Mark unavailable':usd.format(inspected.netUsd)}</output>}{!series.length && <div className="race-empty">{rows.length?'Waiting for public performance samples':'No simulations match these filters'}</div>}
      <div className="race-axis"><span>{marked && end?axisTime(start):'First sample'}</span>{marked && ordered.some(s=>s.points.some(p=>p.value===null)) && <span className="race-gap-key">Dashed · missing mark</span>}<span>{marked && end?axisTime(end):'Latest sample'}</span></div></div></div>;
}
export function PublicArena({initial,cohort}:{initial?:ArenaSimulation[];cohort?:string}){
  return <main className="discovery-shell arena-discover"><nav className="race-tabs" aria-label="Discovery">
    <Link href="/arena" aria-current="page">Arena</Link><Link href="/strategies">Strategies</Link></nav>
    <LiveArena initial={initial} initialCohort={cohort}/></main>;
}
export default function LiveArena({initial,initialCohort}:{initial?:ArenaSimulation[];initialCohort?:string}) {
  const {published,status}=usePublicSimulations(initial);
  const [filter,setFilter]=useState('running'),[market,setMarket]=useState('all'),[query,setQuery]=useState('');
  const [sort,setSort]=useState('return'),[requestedUnit,setUnit]=useState<'return'|'usd'|'marked'>('marked'),[selected,select]=useState('');
  const [cohort,setCohort]=useState(initialCohort??'all');
  const cohorts=new Map<string,ArenaSimulation>();
  for(const row of published)if(!cohorts.has(row.cohort) || (row.experiment?.role==='Variant' && cohorts.get(row.cohort)?.experiment?.role==='Control'))cohorts.set(row.cohort,row);
  const rows=useMemo(()=>published.filter(r=>(filter==='all'||(filter==='running'?activeRun(r):!activeRun(r))) &&
    (cohort==='all'?((r.fills??0)>0 || r.trades>0):r.cohort===cohort) && (market==='all'||r.market===market) && [r.label,r.market,r.agent?.name,r.agent?.host,r.agent?.trader].some(v=>v?.toLowerCase().includes(query.trim().toLowerCase())))
    .sort((a,b)=>{const score=(v:ArenaSimulation)=>sort==='trades'?v.trades:sort==='pnl'?v.pnl:realizedReturn(v);
      return (score(b)??-Infinity)-(score(a)??-Infinity)||a.label.localeCompare(b.label)||a.id.localeCompare(b.id);
    }),[published,filter,market,cohort,query,sort]);
  const ranked=rows.filter(r=>r.trades>0 && realizedReturn(r)!==null).sort((a,b)=>realizedReturn(b)!-realizedReturn(a)!);
  const leader=ranked[0],leaders=leader?ranked.filter(r=>realizedReturn(r)===realizedReturn(leader)):[];
  const focus=rows.find(r=>r.id===selected) ?? leader ?? rows[0];
  const ranks=new Map<number,number>();
  ranked.forEach((r,i)=>{const score=realizedReturn(r)!;if(!ranks.has(score))ranks.set(score,i+1);});
  const hasMarks=rows.some(r=>r.equity?.some(p=>p.netUsd!==null));
  const unit=requestedUnit==='marked' && !hasMarks?'usd':requestedUnit;
  const hasFillCounts=rows.some(r=>r.fills!==undefined);
  const hasFees=rows.some(r=>r.feesUsd!==undefined);
  const stats=[['Running now',published.filter(activeRun).length],['Public simulations',published.length],['Agents competing',new Set(published.filter(activeRun).flatMap(r=>r.agent?[r.agent.id]:[])).size],['Closed paper trades',published.reduce((total,r)=>total+r.trades,0)]] as const;
  const last=rows.reduce((at,r)=>Math.max(at,r.observedAt??0),0);
  return <><div className="race-intro"><p>Public strategies trading paper capital on Phoenix.</p><span className="arena-feed-state" data-ready={status==='ready'}>{status==='ready'?'connected':status==='loading'?'Connecting':'Feed disconnected'}</span></div>
    <dl className="race-totals">{stats.map(([label,n])=><div key={label}><dt>{label}</dt><dd>{status==='loading'||(status==='unavailable'&&!published.length)?'–':number(n)}</dd></div>)}</dl>
    <div className="race-filters"><label>Status <select value={filter} onChange={e=>setFilter(e.target.value)}><option value="running">Running now</option><option value="all">Running and finished</option><option value="finished">Finished</option></select></label>
      <label>Market <select value={market} onChange={e=>setMarket(e.target.value)}><option value="all">All markets</option>{[...new Set(published.map(r=>r.market))].sort().map(m=><option key={m}>{m}</option>)}</select></label>
      <label>Comparison <select value={cohort} onChange={e=>{
        const value=e.target.value;setCohort(value);select('');
        const url=new URL(window.location.href);
        if(value==='all')url.searchParams.delete('cohort');else url.searchParams.set('cohort',value);
        window.history.replaceState(null,'',url);
      }}><option value="all">All comparisons</option>{[...cohorts].map(([id,r])=><option key={id} value={id}>{r.label.split(' · ')[0]}{r.startedAt?' · '+new Date(r.startedAt).toISOString().slice(11,16)+' UTC':''}</option>)}</select></label>
      <label>Sort <select value={sort} onChange={e=>setSort(e.target.value)}><option value="return">Paper return</option><option value="pnl">Realized P&amp;L</option><option value="trades">Closed trades</option></select></label>
      <input type="search" aria-label="Find strategy, trader or agent" placeholder="Find strategy, trader or agent" value={query} onChange={e=>setQuery(e.target.value)}/></div>
    <section className="race-card"><header><div><h2>Paper P&amp;L</h2><p>{unit==='marked'?'Last 15 minutes · Open and closed positions':'Closed trades · Since start'}</p></div>
      <div className="race-chart-controls">
      <select aria-label="Chart metric" value={unit} onChange={e=>setUnit(e.target.value as typeof unit)}>{hasMarks && <option value="marked">Live P&amp;L $</option>}<option value="return">Realized return %</option><option value="usd">Realized P&amp;L $</option></select></div></header>
      <ComparisonChart rows={rows} focus={focus} onSelect={select} unit={unit}/>
      <div className="race-focus">{focus ? <><i style={{background:strokeColor(focus.id)}}/><span><b>{focus.label}</b><small>{credit(focus)}</small></span><strong>{unit==='marked' ? (focus.equity?.at(-1)?.netUsd!=null?usd.format(focus.equity.at(-1)!.netUsd!):'Mark unavailable') : focus.pnl===null ? (focus.trades?'Unscored':'No closed trades') : unit==='usd' ? usd.format(focus.pnl) : realizedReturn(focus)!==null ? percent(realizedReturn(focus)!) : 'Allocation unavailable'}</strong><Link href={'/arena?simulation='+focus.id}>View run</Link></> : <span>Published strategies appear here as their owners share results.</span>}</div>
    </section>
    {(market==='all'||market==='SOL-PERP') && <ArenaSolMarket/>}
    <section className="race-rank"><header><h2>Leaderboard</h2><p>{leader ? leaders.length===1?'Leading by paper return · '+leader.label+' · '+credit(leader):leaders.length+' tied for the leading return' : 'Awaiting a scored return'}{last>0 && <time> · Market update {new Date(last).toISOString().slice(11,19)} UTC</time>}</p></header>
    <div className="race-scroll"><table><thead><tr>{['Rank','Simulation / agent','Market','Status','Performance','Paper return','Realized P&L',hasFillCounts?'Fills / closed':'Closed trades',...(hasFees?['Fees']:[])].map(t=><th key={t}>{t}</th>)}</tr></thead>
    <tbody>{rows.map(r=><tr key={r.id} data-active={r.id===focus?.id} onMouseEnter={()=>select(r.id)} onFocus={()=>select(r.id)}>
      <td>{r.trades>0 ? (ranks.get(realizedReturn(r)!)??'–') : '–'}</td>
      <th><Link href={'/arena?simulation='+r.id}>{r.label}</Link><small>{credit(r)}</small></th><td>{r.market}</td><td><span className="rank-status" data-live={r.status.toLowerCase()==='running'}>{r.status}</span></td>
      <td><Sparkline values={r.curve}/></td><td data-gain={(realizedReturn(r)??0)>0}>{realizedReturn(r)===null?'–':percent(realizedReturn(r)!)}</td><td>{r.pnl===null?'–':usd.format(r.pnl)}</td><td>{hasFillCounts && (String(r.fills??'–')+' / ')}{r.trades}</td>{hasFees && <td>{r.feesUsd==null?'–':usd.format(r.feesUsd)}</td>}
    </tr>)}</tbody></table></div></section>
    </>;
}
