'use client';
import {useState} from 'react';
import Link from 'next/link';
import type {ArenaDecision,ArenaSimulation} from '@market-reps/arena-contract';
import {capital,clock,eventUrl,marks,money,percent} from './arena-equity';
type Point={at:number;netUsd:number|null;gap:number};
function path(points:Point[],x:(at:number)=>number,y:(v:number)=>number){
  let d='',prior:Point|undefined;
  for(const p of points){
    if(p.netUsd!==null)d+=(prior?.netUsd!=null && p.at-prior.at<=Math.max(p.gap,prior.gap)?'L':'M')+x(p.at).toFixed(2)+' '+y(p.netUsd).toFixed(2);
    prior=p;
  }
  return d;
}
export function EquitySpark({row}:{row:ArenaSimulation}){
  const points=marks(row,14400000);
  const end=points.at(-1)?.at??0,visible=points.filter(p=>p.at>=end-14400000);
  const vals=visible.flatMap(p=>p.netUsd??[]);if(!vals.length)return <span>–</span>;
  const lo=Math.min(...vals,0),hi=Math.max(...vals,0),start=visible[0].at;
  return <svg className="arena-spark" viewBox="0 0 82 22" aria-label="Marked paper equity"><path fill="none" stroke="currentColor" d={path(visible,at=>1+80*(at-start)/Math.max(1,end-start),v=>hi===lo?11:2+18*(hi-v)/(hi-lo))}/></svg>;
}
export default function EquityChart({rows,focus,select,decisions=[]}:{rows:ArenaSimulation[];focus?:ArenaSimulation;select:(id:string)=>void;decisions?:ArenaDecision[]}){
  const [windowMs,setWindow]=useState(14400000),[hover,setHover]=useState<number>(),[pin,setPin]=useState<{id:string;at:number}>();
  const inspect=pin?.id===focus?.id&&pin?pin.at:hover;
  const end=Math.max(0,...rows.map(r=>r.equity?.at(-1)?.at??0));
  const traces=rows.flatMap(row=>{
    const size=capital(row);if(!size)return [];
    const points=marks(row,windowMs).filter(p=>p.at>=end-windowMs).map(p=>({...p,netUsd:p.netUsd===null?null:p.netUsd*100/size}));
    return points.some(p=>p.netUsd!==null)?[{row,points}]:[];
  });
  const start=Math.min(end-1000,...traces.map(t=>t.points[0].at));
  const x=(at:number)=>1000*(at-start)/(end-start);
  let low=0,high=0;
  for(const t of traces)for(const p of t.points)if(p.netUsd!==null){low=Math.min(low,p.netUsd);high=Math.max(high,p.netUsd);}
  const pad=Math.max((high-low)*.12,.005);high+=pad;low-=pad;
  const y=(v:number)=>6+178*(high-v)/(high-low);
  const chosen=traces.find(t=>t.row.id===focus?.id);
  const events=focus?[...(focus.events??[]),...decisions.flatMap(d=>d.readings.filter(r=>r.id===focus.id).map(r=>({at:d.at,sequence:d.sequence,kind:r.action})))].filter(e=>e.at>=start&&e.at<=end):[];
  const nearest=inspect==null?undefined:chosen?.points.reduce<Point|undefined>((a,p)=>!a||Math.abs(inspect-p.at)<Math.abs(inspect-a.at)?p:a,undefined);
  const read=nearest&&Math.abs(nearest.at-inspect!)<nearest.gap/2?nearest:undefined;
  const before=read&&chosen?chosen.points[chosen.points.indexOf(read)-1]:undefined;
  const change=read?.netUsd!=null&&before?.netUsd!=null&&read.at-before.at<=Math.max(read.gap,before.gap)?read.netUsd-before.netUsd:null;
  const event=inspect==null?undefined:events.find(e=>e.at===inspect);
  const dense=traces.length>16;
  // At each UTC bucket use the last available observation, within its freshness window.
  const quantiles=dense?Array.from({length:121},(_,i)=>{
    const at=start+(end-start)*i/120;
    const values=traces.flatMap(t=>{
      let lo=0,hi=t.points.length;
      while(lo<hi){const m=(lo+hi)>>>1;if(t.points[m].at<=at)lo=m+1;else hi=m;}
      const p=t.points[lo-1];return p?.netUsd!=null && at-p.at<=p.gap && at<=t.points.at(-1)!.at?[p.netUsd]:[];
    }).sort((a,b)=>a-b);
    const q=(v:number)=>values.length>=3?values[Math.round((values.length-1)*v)]:null;
    return {at,low:q(.1),mid:q(.5),high:q(.9)};
  }):[];
  return <section className="race-card equity-panel"><header><div><h2>Paper return over time</h2><p>Return since start · UTC{dense?' · Median and middle 80%':''}</p></div>
    <select aria-label="Chart window" value={windowMs} onChange={e=>{setWindow(Number(e.target.value));setHover(undefined);setPin(undefined);}}><option value={900000}>Last 15 minutes</option><option value={14400000}>Last 4 hours</option><option value={86400000}>Last 24 hours</option></select></header>
    <div className="race-chart"><div className="race-scale">{[high,0,low].map((v,i)=><span key={i} style={{top:y(v)/196*100+'%'}}>{percent(v)}</span>)}</div>
    <div className="race-stage"><svg viewBox="0 0 1000 196" preserveAspectRatio="none" aria-label="Marked paper return histories" onPointerMove={e=>{const b=e.currentTarget.getBoundingClientRect();setHover(start+(end-start)*(e.clientX-b.left)/b.width);}}>
    {[high,0,low].map((v,i)=><path key={i} d={'M0 '+y(v)+'H1000'} className={v===0?'race-zero':'race-grid'}/>)}
    {quantiles.map((q,i)=>{const prev=quantiles[i-1];return prev && [q.low,q.high,q.mid,prev.low,prev.high,prev.mid].every(v=>v!=null) && <g key={i}><polygon fill="#808c9a33" points={[[prev.at,prev.low],[q.at,q.low],[q.at,q.high],[prev.at,prev.high]].map(([at,v])=>[x(at!),y(v!)].join(',')).join(' ')}/><line stroke="#999" x1={x(prev.at)} x2={x(q.at)} y1={y(prev.mid!)} y2={y(q.mid!)}/></g>;})}
    {[...(!dense?traces.filter(t=>t!==chosen):[]),...(chosen?[chosen]:[])].map(t=>{
      const d=path(t.points,x,y);
      return <g key={t.row.id} data-focus={t===chosen}><path className="race-line" d={d}/><path className="race-target" d={d} onClick={()=>{select(t.row.id);if(hover!=null)setPin({id:t.row.id,at:hover});}}><title>{t.row.label}</title></path></g>;
    })}
    {events.map((ev,i)=><line key={i} x1={x(ev.at)} x2={x(ev.at)} y1="186" y2="194" stroke="#a0adb9" strokeWidth="3" onPointerMove={e=>{e.stopPropagation();setHover(ev.at);}} onClick={()=>focus&&setPin({id:focus.id,at:ev.at})}><title>{ev.kind} · {clock(ev.at)}</title></line>)}
    {read && <line className="race-crosshair" x1={x(read.at)} x2={x(read.at)} y1="0" y2="184"/>}</svg>
    {!traces.length && <div className="race-empty">Awaiting recorded equity</div>}
    <div className="race-axis"><span>{end?clock(start):''}</span><span>{end?clock(end):''}</span></div></div></div>
    {focus && <div className="equity-caption"><b>{focus.label}</b>{read && <span>{clock(read.at)} · {read.netUsd===null?'Mark unavailable':percent(read.netUsd)+' · '+money(read.netUsd*capital(focus)!/100)}</span>}
    {pin?.id===focus.id&&pin&&change!==null && <small>{money(change*capital(focus)!/100)} since previous mark</small>}
    {pin?.id===focus.id&&pin&&<button className="race-group" onClick={()=>setPin(undefined)}>Unpin</button>}
    {event && <Link href={eventUrl(focus.id,event.sequence)}>{event.kind} · Open in Terminal</Link>}</div>}
  </section>;
}
