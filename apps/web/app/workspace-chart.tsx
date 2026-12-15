'use client';
import {useState} from 'react';
import {cash,signed,stamp,type Run} from './workspace-data';
import {EquityArea,equityColor,equityPath} from './equity-area';

const periods={'15m':900000,'4h':14400000,'24h':86400000};
const metrics=['Realized','Account value','Net P&L','Drawdown'] as const;
export default function WorkspaceChart({run,index,inspect}:{run:Run;index:number;inspect:(sequence:number)=>string}){
  const [period,setPeriod]=useState<keyof typeof periods>('24h');
  const canCompare=run.variants.every(v=>v.settlements.length>0);
  const [choice,select]=useState<typeof metrics[number]>(canCompare?'Realized':'Net P&L');
  const metric=choice==='Realized'&&!canCompare?'Net P&L':choice;
  const realized=metric==='Realized';
  const [cursor,move]=useState<number>();
  const end=realized?run.at:run.history.at(-1)?.at??run.at;
  const start=Math.max(run.startedAt,end-periods[period]);
  const x=(at:number)=>Math.max(0,Math.min(1,(at-start)/Math.max(1,end-start)));
  const format=(n:number)=>metric==='Drawdown'?n.toFixed(2)+'%':metric==='Net P&L'?signed(n):cash(n);
  let peak=run.capital;
  const curves=realized?run.variants.map(v=>{
    const initial=v.settlements.filter(p=>p.at<=start).at(-1)?.netUsd??0;
    const values=[{at:start,value:initial},...v.settlements.filter(p=>p.at>start).map(p=>({at:p.at,value:p.netUsd}))];
    return [...values,{at:end,value:values.at(-1)!.value}];
  }):[];
  const points=realized?curves[index]:run.history.filter(p=>p.at>=start).map(({at,netUsd})=>{
    if(netUsd==null)return {at,value:null};
    const amount=run.capital+netUsd;
    peak=Math.max(peak,amount);
    return {at,value:metric==='Drawdown'?100*(amount-peak)/peak:metric==='Net P&L'?netUsd:amount};
  });
  const values=realized?curves.flatMap(c=>c.map(p=>p.value)):points.flatMap(p=>p.value==null?[]:[p.value]);
  const baseline=metric==='Account value'?run.capital:0;
  const max=Math.max(baseline,...values),min=Math.min(baseline,...values);
  const span=max-min||1;
  const y=(value:number)=>max===min?100:16+168*(max-value)/span;
  const project=(at:number)=>x(at)*600;
  const selected=equityPath(realized?points:points.map(p=>({...p,gap:120000})),project,y,200,realized);
  const chosen=cursor===undefined?undefined:realized?{at:start+(end-start)*cursor,value:curves[index].filter(p=>x(p.at)<=cursor).at(-1)?.value}:points.reduce((a,b)=>Math.abs(x(b.at)-cursor)<Math.abs(x(a.at)-cursor)?b:a,points[0]);
  const events=run.events.filter(e=>e.at>=start && e.at<=end);
  const ticks=Array.from(new Map(events.map(e=>[Math.round(x(e.at)*80),e])).values());
  const last=points.at(-1);
  const color=equityColor((last?.value??baseline)-baseline);
  return <div className="ws-plot">
    <div className="ws-flex"><div className="ws-tabs">{metrics.filter(m=>m!=='Realized'||canCompare).map(m=><button key={m} aria-pressed={metric===m} onClick={()=>select(m)}>{m}</button>)}</div>
      <select aria-label="Chart period" value={period} onChange={e=>setPeriod(e.target.value as keyof typeof periods)}>
        {Object.keys(periods).map(p=><option key={p}>{p}</option>)}</select></div>
    {!values.length?<div className="ws-unmarked">Waiting for a verified price mark</div>:<>
      <div className="ws-graph" onPointerMove={e=>{const r=e.currentTarget.getBoundingClientRect();move((e.clientX-r.left)/r.width);}} onPointerLeave={()=>move(undefined)}>
        <svg viewBox="0 0 600 200" preserveAspectRatio="none" aria-label={metric+' over '+period} role="img">
          {[16,100,184].map(h=><path key={h} d={'M0 '+h+'H600'} stroke="var(--line)" strokeDasharray="3 5"/>)}
          {realized&&curves.map((curve,i)=>i!==index&&<path key={i} d={equityPath(curve,project,y,200,true).line} stroke="var(--muted)" strokeOpacity=".5" vectorEffect="non-scaling-stroke" fill="none"/>)}
          <g style={{color}}>
            <EquityArea area={selected.area}/>
            <path d={selected.line} stroke="currentColor" strokeWidth="1.65" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" fill="none"/>
          </g>
        </svg>
        {last?.value!=null&&<i className="ws-dot" style={{color,top:y(last.value)/2+'%'}}/>}
        <small className="ws-high">{format(max)}</small>{min!==max&&<small className="ws-low">{format(min)}</small>}
        {chosen&&<div className="ws-cursor" style={{left:x(chosen.at)*100+'%'}}><span style={x(chosen.at)>.5?{right:5}:{left:5}}>
          {stamp(chosen.at)} · {chosen.value==null?'No mark':format(chosen.value)}</span></div>}
        {ticks.map(e=><a key={e.sequence} className="ws-event" style={{left:100*x(e.at)+'%'}} href={inspect(e.sequence)}
          aria-label={e.kind+' '+stamp(e.at)}><span style={x(e.at)>.5?{right:0}:{left:0}}>{e.kind} · {stamp(e.at)} · Inspect</span></a>)}
      </div>
      <div className="ws-flex ws-axis"><small>{stamp(start)}</small>{realized&&curves.length>1&&<small>All variants · selected in front</small>}<small>{stamp(end)}</small></div>
    </>}
  </div>;
}
