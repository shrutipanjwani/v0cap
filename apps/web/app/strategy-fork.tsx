'use client';

import {useEffect,useState} from 'react';
import Link from 'next/link';
import {describeLabRule,type ArenaFork} from '@market-reps/arena-contract';
import {requestArena} from './arena-api';
import {btcReplayPresets} from './btc-replay-presets';
import {SizedReplay} from './btc-strategy-replay';

export default function StrategyFork({id}:{id:string}) {
  const [fork,setFork]=useState<ArenaFork>(),[size,setSize]=useState('1000');
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    requestArena<ArenaFork>('/api/arena/forks/'+encodeURIComponent(id),{signal:controller.signal})
      .then(setFork).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return ()=>controller.abort();
  },[id]);
  async function copy(){
    if(!fork || busy)return;
    setBusy(true);setError('');
    try {
      const {thesis}=await requestArena<{thesis:{id:string}}>('/api/theses',{method:'POST',
        headers:{'Content-Type':'application/json',Authorization:'Bearer wallet-session'},
        body:JSON.stringify({forkId:id,title:fork.label,market:fork.market,notionalUsd:Number(size)})});
      window.location.assign('/terminal?'+new URLSearchParams({view:'workspace',accountThesis:thesis.id,market:fork.market}));
    } catch(e){setError(e instanceof Error?e.message:'Could not fork strategy.');setBusy(false);}
  }
  return <main className="arena-discover catalog-replay"><Link href="/arena">‹ Arena</Link>
    {fork ? <><header className="catalog-head"><small>{fork.market}</small><h1>{fork.label}</h1></header>
      {fork.kind==='btc' ? <SizedReplay strategy={btcReplayPresets.find(p=>p.preset===fork.preset)!} fork={fork}/> :
        <><p>{describeLabRule(fork.draft)}</p><form className="race-filters" onSubmit={e=>{e.preventDefault();void copy();}}>
          <label>Paper size ($)<input type="number" required min=".01" step=".01" value={size} onChange={e=>setSize(e.target.value)}/></label>
          <button disabled={busy}>{busy?'Creating workspace…':'Fork into my private workspace'}</button></form></>}</> :
      !error && <p role="status">Loading strategy…</p>}
    {error && <p role="alert">{error}</p>}</main>;
}
