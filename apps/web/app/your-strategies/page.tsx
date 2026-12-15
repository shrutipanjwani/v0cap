'use client';
import {useEffect,useState} from 'react';
import Link from 'next/link';
import {requestArena} from '../arena-api';
import {useDashboardAccount} from '../dashboard';
import {deviceWorkspaces} from '../thesis-access';
import WalletAccess from '../wallet-access';

type Run={id:string;workspace:string;title:string;market:string;startedAt:number;status:string;href:string;inspect?:string};
export default function YourStrategies(){
  const {identity,failed,refresh}=useDashboardAccount();
  const [runs,setRuns]=useState<Run[]>(),[error,setError]=useState(false);
  const [device,setDevice]=useState<ReturnType<typeof deviceWorkspaces>>([]);
  useEffect(()=>{try{setDevice(deviceWorkspaces());}catch{}},[]);
  useEffect(()=>{
    const c=new AbortController();let timer:ReturnType<typeof setTimeout>;
    setRuns(undefined);setError(false);
    async function load(){
      try{const r=await requestArena<Run[]>('/api/identity/paper-runs',{signal:c.signal});
        if(!c.signal.aborted){setRuns(r);setError(false);}}
      catch{if(!c.signal.aborted)setError(true);}
      finally{if(!c.signal.aborted)timer=setTimeout(load,15000);}
    }
    if(identity?.signedIn)void load();
    return ()=>{c.abort();clearTimeout(timer);};
  },[identity]);
  const workspaces=identity?.workspaces??[];
  return <main className="dash-page personal-runs"><div className="dash-tabs"><Link aria-current="page" href="/your-strategies">Paper runs <small>{runs?.length}</small></Link><span aria-disabled="true">Live runs <small>Soon</small></span></div>
    {failed||error?<div className="dash-empty"><p>Could not load your paper runs.</p><button onClick={refresh}>Retry</button></div> :
    !identity || identity.signedIn && !runs?<p role="status">Loading paper runs…</p> :
    runs?.length?<section className="run-list" aria-label="Paper runs"><div className="run-columns" aria-hidden="true"><span>Strategy</span><span>Status</span><span>Started</span><span/></div>{runs.map(r=><article key={r.workspace+r.id} className="personal-run">
      <div><Link href={r.href}>{r.title}</Link><small>{r.market}</small></div>
      <span className="run-state" data-running={r.status==='running'}>{r.status}</span>
      <time dateTime={r.startedAt?new Date(r.startedAt).toISOString():undefined}>{r.startedAt?new Date(r.startedAt).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'Recorded run'}</time>{r.inspect && <Link className="dash-action" href={r.inspect}>Inspect signals</Link>}</article>)}</section> :
    <section className="dash-empty"><h2>{identity.signedIn?'Your first paper run':'Your paper runs'}</h2><p>{identity.signedIn?'Choose a strategy to simulate on Phoenix.':'Sign in to see your strategies and paper results.'}</p>{identity.signedIn?<Link className="dash-action" href="/strategies">Browse strategies</Link>:<WalletAccess/>}</section>}
    {(workspaces.length>0 || device.length>0) && <details className="personal-workspaces"><summary>Manage workspaces</summary>{workspaces.map(w=><div className="dash-row" key={w.id}><Link href={'/terminal?'+new URLSearchParams({view:'workspace',accountThesis:w.id,market:w.market})}>{w.title}</Link><small>{w.market}</small></div>)}
    {device.filter(d=>!workspaces.some(w=>w.id===d.id)).map(w=><div className="dash-row" key={w.id}><Link href={'/terminal?'+new URLSearchParams({view:'workspace',deviceThesis:w.id,market:w.market})}>{w.title}</Link><small>On this device</small></div>)}</details>}
  </main>;
}
