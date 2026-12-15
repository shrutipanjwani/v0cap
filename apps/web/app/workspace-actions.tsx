'use client';
import {useEffect,useRef,useState,type ReactNode} from 'react';
import Link from 'next/link';
import {btcSettings,labMetrics,labSignals} from '@market-reps/arena-contract';
import {cash,runUrl,session,type Run,type Variant} from './workspace-data';
import {requestArena} from './arena-api';
import {useRunPublications} from './run-publications';

export type Panel='Run variations'|'Fork'|'Share'|'Code'|'Agent'|'Stop run';
export type Context={workspace:string;title:string;run:Run;index:number;agent?:string};
const baseUrl=(w:string)=>'/api/theses/'+encodeURIComponent(w);
const runPath=(ctx:Context)=>baseUrl(ctx.workspace)+'/continuous/'+encodeURIComponent(ctx.run.id);
function Copy({text,label='Copy'}:{text:string;label?:string}){
  const [status,set]=useState('');
  useEffect(()=>set(''),[text]);
  return <button type="button" onClick={()=>navigator.clipboard.writeText(text).then(()=>set('Copied'),()=>set('Select and copy manually'))}>{status||label}</button>;
}
function Share({workspace,variant}:{workspace:string;variant:Variant}){
  const visibility=useRunPublications(baseUrl(workspace)+'/publications','wallet-session',variant.id);
  const row=visibility.rows.find(r=>r.id===variant.id);
  return <><p>Workspace only keeps results here. A private listing shows your score. A public listing also shares the rules for anyone to fork.</p>
    {row?visibility.button(row):!visibility.error&&<p>{visibility.rows.length?'Sharing is unavailable for this version.':'Loading visibility…'}</p>}
    {row?.published&&row.publicFork&&<Copy text={location.origin+'/arena?simulation='+variant.id} label="Copy public link"/>}
    {visibility.error&&<p role="alert">{visibility.error} <button onClick={visibility.retry}>Retry</button></p>}</>;
}
function VariantForm({ctx,fork}:{ctx:Context;fork:boolean}){
  const {run,index,title}=ctx;
  const v=run.variants[index];
  const btc=run.btc,setting=btc&&btcSettings[btc.preset];
  const last=v.draft?.conditions?.at(-1);
  const field=last?labMetrics[last.metric]:v.draft&&labSignals[v.draft.kind];
  const label=setting?.parameter??(field?field.name+' ('+field.unit+')':'Threshold');
  const original=btc?.values[index]??last?.threshold??v.draft?.threshold;
  const others=setting?.values??run.variants.filter(r=>r.draft?.kind===v.draft?.kind &&
    r.draft?.conditions?.at(-1)?.metric===last?.metric).map(r=>r.draft?.conditions?.at(-1)?.threshold??r.draft?.threshold);
  const [values,edit]=useState(Array.from(new Set(others)).filter(n=>n!==undefined&&n!==original).slice(0,5).join(', '));
  const [name,rename]=useState((title+' · '+v.name).slice(0,120));
  const [error,fail]=useState(''),[busy,setBusy]=useState(false);
  const [requestId]=useState(()=>crypto.randomUUID());
  const numbers=values.split(',').map(s=>s.trim()?Number(s):NaN);
  async function submit(){
    if(busy)return;
    if(!fork&&(numbers.length>5||!numbers.every(Number.isFinite)||new Set([original,...numbers]).size!==numbers.length+1)){
      fail('Enter one to five distinct numbers, excluding the original.');return;
    }
    setBusy(true);fail('');
    try{
      const result=await requestArena<{workspace:string;run:string}>(runPath(ctx)+'/branch',{method:'POST',
        headers:{...session,'Content-Type':'application/json'},body:JSON.stringify({variantId:v.id,requestId,...(fork?{title:name}:{values:numbers})})});
      location.assign(runUrl(result.workspace,result.run));
    }catch(e){fail(e instanceof Error?e.message:'Could not start the run.');setBusy(false);}
  }
  return <form onSubmit={e=>{e.preventDefault();void submit()}}>
    {fork?<><p>Start a private paper run with just this version. The original keeps running independently. Agent access and sharing stay with the original workspace.</p>
      <label>New workspace<input required maxLength={120} value={name} onChange={e=>rename(e.target.value)}/></label></>:
      <><p>Keep {original} as the original. Change only {label.toLowerCase()} and start all versions together in this workspace.</p>
        <label>{label}<input required autoComplete="off" value={values} onChange={e=>edit(e.target.value)}/></label>
        <small>Up to five values, separated by commas.</small></>}
    <div className="ws-flex"><span>{run.market}</span><span>{cash(run.capital)} paper each</span></div>
    {!run.runtimeSha256&&<small>This run saved its rules only. New runs use the current engine.</small>}
    {error&&<p role="alert">{error}</p>}
    <button className="ws-primary" disabled={busy}>{busy?'Starting…':fork?'Fork and start paper run':'Start paper comparison'}</button>
  </form>;
}
function AgentTask({ctx}:{ctx:Context}){
  const v=ctx.run.variants[ctx.index];
  const prompt='Use my v0cap paper connection for workspace '+ctx.workspace+'. Call get_experiment_ledger for run '+ctx.run.id+
    '. Explain the latest entry or skip for variant '+v.reference+(v.digest?' (version '+v.digest+')':'')+
    '. Use the actual signal values, fills and costs. Link to the deciding packets. Read only.';
  return ctx.agent?<><p>{ctx.agent} has an active paper grant for this workspace. Send this question in your agent’s chat.</p>
    <textarea aria-label="Question for your agent" readOnly rows={7} value={prompt}/><Copy text={prompt} label="Copy question"/></>:
    <><p>Paste this in your agent. On the approval screen, select {ctx.title} ({ctx.workspace.slice(0,8)}).</p>
    <Copy label="Copy connection prompt" text={'Read '+location.origin+'/agents.md. Request a connection without an experiment. Give me the approval link to select my existing workspace '+ctx.workspace+'. After approval, confirm the workspace ID matches before continuing. '+prompt}/>
    <Link href="/connections">Connection guides</Link></>;
}
function Code({ctx}:{ctx:Context}){
  const {run,index}=ctx;
  const v=run.variants[index];
  const files:Record<string,unknown>={
    'strategy.json':v.draft??(run.btc?{preset:run.btc.preset,value:run.btc.values[index],notionalUsd:run.capital,market:run.market,runtimeSha256:run.runtimeSha256}:{name:v.name,reference:v.reference}),
    'execution.json':run.execution,
    ...(run.graph&&{'run-graph.json':run.graph}),
    ...(run.runtimeSha256&&{'runtime.cjs':null})
  };
  const [file,open]=useState('strategy.json');
  const [code,save]=useState(''),[error,fail]=useState('');
  const [offset,page]=useState(0);
  const path=runPath(ctx);
  useEffect(()=>{
    if(file!=='runtime.cjs'||code)return;
    const c=new AbortController();
    fail('');
    requestArena<{code:string;digest:string}>(path+'/runtime',{headers:session,signal:c.signal}).then(r=>{
      if(r.digest!==run.runtimeSha256)throw Error('The runtime version changed.');
      if(!c.signal.aborted)save(r.code);
    }).catch(e=>{if(!c.signal.aborted)fail(e.message)});
    return ()=>c.abort();
  },[path,file,code,run.runtimeSha256]);
  const raw=file==='runtime.cjs'?code:JSON.stringify(files[file],null,2);
  const lines=raw.split('\n');
  const digest=file==='runtime.cjs'?run.runtimeSha256:v.digest;
  return <div className="ws-code">
    <div className="ws-tabs">{Object.keys(files).map(f=><button key={f} aria-pressed={file===f} onClick={()=>{open(f);page(0)}}>{f}</button>)}</div>
    {digest&&<small title={digest}>{file==='runtime.cjs'?'Runtime':'Strategy'} · {digest.slice(0,14)}</small>}
    {raw?<><pre key={file+offset} tabIndex={0}>{lines.slice(offset,offset+250).map((line,i)=><div key={i}><b>{offset+i+1}</b>{file==='runtime.cjs'?line:
      line.split(/("(?:[^"\\]|\\.)*")/g).map((part,j)=>j%2?<span key={j}>{part}</span>:part)}</div>)}</pre>
      <div className="ws-flex"><Copy text={raw} label="Copy file"/>
        <a download={file} href={'data:text/plain;charset=utf-8,'+encodeURIComponent(raw)}>Download</a>
        {lines.length>250&&<><button disabled={!offset} onClick={()=>page(offset-250)}>Previous</button>
        <button disabled={offset+250>=lines.length} onClick={()=>page(offset+250)}>Next</button></>}</div>
    </>:<p>{error||'Loading verified runtime…'}</p>}
  </div>;
}
function Stop({ctx,refresh}:{ctx:Context;refresh:()=>void}){
  const [busy,set]=useState(false),[error,fail]=useState('');
  async function stop(){
    set(true);
    try{
      await requestArena(baseUrl(ctx.workspace)+'/continuous/stop',{method:'POST',headers:{...session,'Content-Type':'application/json'},body:JSON.stringify({runId:ctx.run.id})});
      refresh();
    }catch(e){set(false);fail(e instanceof Error?e.message:'Could not stop this run.')}
  }
  return <><p>Stop all {ctx.run.variants.length} simulations in this run? Its history will stay available.</p>
    <button disabled={busy} onClick={stop}>Stop paper run</button>{error&&<p role="alert">{error}</p>}</>;
}
export default function WorkspacePanel({ctx,panel,close,refresh}:{ctx:Context;panel:Panel;close:()=>void;refresh:()=>void}){
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{ref.current?.showModal()},[]);
  const v=ctx.run.variants[ctx.index];
  let body:ReactNode;
  switch(panel){
    case 'Run variations':case 'Fork':body=<VariantForm ctx={ctx} fork={panel==='Fork'}/>;break;
    case 'Share':body=<Share workspace={ctx.workspace} variant={v}/>;break;
    case 'Code':body=<Code ctx={ctx}/>;break;
    case 'Agent':body=<AgentTask ctx={ctx}/>;break;
    case 'Stop run':body=<Stop ctx={ctx} refresh={refresh}/>;break;
  }
  return <dialog ref={ref} className="ws-drawer" data-code={panel==='Code'} aria-label={panel} onClose={close}
    onClick={e=>{if(e.target===ref.current)ref.current.close()}}>
    <section><header className="ws-flex"><h2>{panel}</h2><button aria-label="Close panel" onClick={()=>ref.current?.close()}>×</button></header>
    <strong>{panel==='Stop run'?ctx.title:v.name}</strong>{body}</section>
  </dialog>;
}
