'use client';
import Link from 'next/link';
import {useEffect,useState} from 'react';
import {describeLabRule,labSignals,type CatalogScore,type OfficialStrategy} from '@market-reps/arena-contract';
import {requestArena} from './arena-api';

type Result=CatalogScore & {feesUsd:number};
type Evidence={label:string;result:Result};
const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const post=(body:object,signal?:AbortSignal)=>({method:'POST',signal,headers:{'Content-Type':'application/json',Authorization:'Bearer wallet-session'},body:JSON.stringify(body)});

function PrivatePaperRun({strategy,threshold}:{strategy:OfficialStrategy;threshold:number}) {
  const [workspace,setWorkspace]=useState<{id:string;version:number}>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [size,setSize]=useState('25000');
  const workspacePath=(id:string)=>'/terminal?'+new URLSearchParams({view:'workspace',market:strategy.market,accountThesis:id});
  async function start(){
    setBusy(true); setError('');
    try {
      let target=workspace;
      if (!target) {
        const {thesis}=await requestArena<{thesis:{id:string;version:number}}>('/api/theses',post({
          title:strategy.name,market:strategy.market,notionalUsd:Number(size),catalogId:strategy.id,threshold,visibility:'private',
        }));
        target={id:thesis.id,version:thesis.version};setWorkspace(target);
      }
      await requestArena('/api/theses/'+target.id+'/continuous',post({reviewedVersion:target.version}));
      window.location.assign(workspacePath(target.id));
    } catch(cause){setError(cause instanceof Error?cause.message:'Could not start the paper run.');}
    finally{setBusy(false);}
  }
  return <form className="race-filters" onSubmit={event=>{event.preventDefault();void start();}}>
    <label>Paper size per strategy ($)<input type="number" aria-label="Paper size per strategy" min=".01" step=".01" value={size} required disabled={busy||!!workspace} onChange={e=>setSize(e.target.value)}/></label>
    <button disabled={busy}>{busy?'Starting…':workspace?'Resume private launch':'Start private paper run'}</button>
    {error && <p role="alert">{error} {workspace && <Link href={workspacePath(workspace.id)}>Open saved workspace</Link>}</p>}
  </form>;
}

export default function CatalogReplay({strategy}:{strategy:OfficialStrategy}) {
  const signal=labSignals[strategy.draft.kind],original=strategy.draft.threshold;
  const [input,edit]=useState(String(original)),[threshold,setThreshold]=useState(original),[revision,retry]=useState(0);
  const [evidence,setEvidence]=useState<Evidence[]|null>(null),[error,setError]=useState('');
  useEffect(()=>{
    const abort=new AbortController();
    const run=async(label:string,settings:{threshold:number;control?:boolean;holdout?:boolean}):Promise<Evidence>=>({
      label,result:await requestArena<Result>('/api/arena/catalog/'+strategy.id+'/replay',post(settings,abort.signal)),
    });
    setEvidence(null);setError('');
    const runs:Promise<Evidence[]> = Promise.all([
      ...(strategy.control?[run('Control',{threshold:original,control:true})]:[]),
      run('Original · '+original+' '+signal.unit,{threshold:original}),
      ...(threshold===original?[]:[run('Edited · '+threshold+' '+signal.unit,{threshold})]),
      ...(strategy.hasHoldout?[run('Holdout · '+threshold+' '+signal.unit,{threshold,holdout:true})]:[]),
    ]);
    runs.then(rows=>{if(!abort.signal.aborted)setEvidence(rows);}).catch(e=>{if(!abort.signal.aborted)setError(e.message);});
    return ()=>abort.abort();
  },[strategy,signal.unit,original,threshold,revision]);
  return <main className="arena-discover catalog-replay"><Link href="/strategies">‹ Strategies</Link>
    <header className="catalog-head"><small>{strategy.market} · {strategy.family}</small><h1>{strategy.name}</h1>
      <p>{describeLabRule({...strategy.draft,threshold})}</p>{strategy.control && <p>Control · {describeLabRule(strategy.control)}</p>}</header>
    <form className="race-filters" onSubmit={e=>{e.preventDefault();setThreshold(Number(input));retry(n=>n+1);}}>
      <label>Signal threshold <input aria-label="Signal threshold" type="number" required min={signal.min} max={signal.max} step={signal.step} value={input} onChange={e=>edit(e.target.value)}/> {signal.unit}</label><button>Replay on the same tape</button></form>
    <section className="race-card"><header><div><h2>Recorded paper results</h2><p>$25,000 order size · 10-second hold · 250 ms latency · Before funding</p></div></header>
    {error?<p role="alert">{error} <button onClick={()=>retry(n=>n+1)}>Retry</button></p>:!evidence?<p role="status">Replaying the Phoenix tape…</p>:
    <div className="race-scroll"><table><thead><tr>{['Rule','Before fees','Fees','Net P&L','Closed','Scored windows','Recorded (UTC)'].map(c=><th key={c}>{c}</th>)}</tr></thead><tbody>
      {evidence.map(({label,result:r})=><tr key={label}><th>{label}</th><td>{r.netUsd===null||r.unscored?'–':money.format(r.netUsd+r.feesUsd)}</td><td>{money.format(r.feesUsd)}</td>
      <td data-gain={(r.netUsd??0)>0}>{r.netUsd===null?'Unscored':money.format(r.netUsd)+(r.unscored?' · partial':'')}</td><td>{r.closed}</td><td>{r.windows-r.unscored} / {r.windows}</td>
      <td>{r.startedAt?new Date(r.startedAt).toISOString().slice(0,16).replace('T',' '):'–'}</td></tr>)}</tbody></table></div>}</section>
    {evidence && <PrivatePaperRun key={strategy.id+':'+threshold} strategy={strategy} threshold={threshold}/>}</main>;
}
