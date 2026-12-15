'use client';
import Link from 'next/link';
import {useEffect,useState} from 'react';
import type {PhoenixSignalGraph} from '@market-reps/execution/phoenix';
import {requestArena} from '../arena-api';
import {useDashboardAccount} from '../dashboard';
import {deviceWorkspaces} from '../thesis-access';
import BookLevels from './book-levels';
import SignalGraph from './signal-graph';
type Reading={reference:string;action:string;momentumBps?:number;dispersionBps?:number;bidDepthSharePct?:number};
type Book={slot:number;bids:[number,number][];asks:[number,number][]};
type Order={orderId:number|string;reference:string;leg?:string;side?:string;lots?:string;arrivalAt?:number;terms?:{requestedBaseLots:string}};
type Fill={arrivalBook?:Book;orderId?:number;reference:string;at:number;leg:string;filledBaseLots:string;quoteLots:string;feeQuoteLots:string;slot?:number;reason?:string};
type Result={market:string;names:{reference:string;name:string}[];graph?:PhoenixSignalGraph;decimals?:number;packet:{at:number;sequence:number;previous?:number;next?:number;
  values?:Record<string,boolean|number|null>;book?:Book;decisions:Reading[];intents:Order[];accounts:Fill[]}|null};
const stamp=(n:number)=>new Date(n).toISOString().slice(11,23)+' UTC';
export default function RunSignals({workspace,run,sequence}:{workspace:string;run:string;sequence?:string}){
  const {identity}=useDashboardAccount();
  const [result,set]=useState<Result>(),[error,fail]=useState(''),[rev,retry]=useState(0);
  const query=new URLSearchParams({view:'signals',workspace,run});
  const href=(s?:number)=>'/terminal?'+query+(s?'&sequence='+s:'');
  useEffect(()=>{
    const c=new AbortController();let timer:ReturnType<typeof setTimeout>;
    set(undefined);fail('');
    const token=deviceWorkspaces().find(w=>w.id===workspace)?.token??'wallet-session';
    async function read(){
      try{const r=await requestArena<Result>('/api/theses/'+encodeURIComponent(workspace)+'/continuous/'+encodeURIComponent(run)+'/inspect'+(sequence?'?sequence='+encodeURIComponent(sequence):''),
        {headers:{Authorization:'Bearer '+token},signal:c.signal});if(!c.signal.aborted){set(r);fail('');}}
      catch(e){if(!c.signal.aborted){set(undefined);fail(e instanceof Error?e.message:'Run unavailable.');}}
      finally{if(!sequence&&!c.signal.aborted)timer=setTimeout(read,3000);}
    }
    void read();return ()=>{c.abort();clearTimeout(timer);};
  },[workspace,run,sequence,rev,identity?.wallet,identity?.signedIn]);
  const p=result?.packet,book=p?.book,base=result?.market.replace('-PERP','');
  const amount=(s:string)=>result?.decimals==null?s+' lots':(Number(s)/10**result.decimals).toLocaleString('en-US',{maximumFractionDigits:12})+' '+base;
  const name=(ref:string)=>result?.names.find(n=>n.reference===ref)?.name??ref;
  return <main className="dash-page signals"><header className="signal-title"><div><small>{result?.market} · Private worker ledger</small><h1>{sequence?'Recorded packet':'Latest worker packet'}</h1></div>
    <Link href="/your-strategies">Your strategies</Link></header>
    {error?<p role="alert">{error} <button onClick={()=>retry(n=>n+1)}>Retry</button></p>:!result?<p>Loading worker evidence…</p>:<>
      {p && <nav className="signal-windows" aria-label="Worker packet navigation">{p.previous && <Link href={href(p.previous)}>Previous</Link>}<Link href={href(p.sequence)}>Packet {p.sequence} · {stamp(p.at)}</Link>{p.next && <Link href={href(p.next)}>Next</Link>}{sequence && <Link href={href()}>Follow latest</Link>}</nav>}
      {result.graph && <SignalGraph graph={result.graph} names={result.names} values={p?.values}/>}
      {p?<><section className="dash-box"><h2>Decisions</h2>{p.decisions.length?p.decisions.map((d,i)=><div className="dash-row" key={i}><strong>{name(d.reference)}</strong><span>{d.action}</span><small>{[d.dispersionBps!=null && d.dispersionBps.toFixed(2)+' bps dispersion',d.momentumBps!=null && d.momentumBps.toFixed(2)+' bps momentum',d.bidDepthSharePct!=null && d.bidDepthSharePct.toFixed(2)+'% bid depth'].filter(Boolean).join(' · ')}</small></div>):<p>No decision on this packet.</p>}</section>
      {book && <section className="dash-box"><h2>Worker book · slot {book.slot}</h2><BookLevels book={book}/></section>}
      {(p.intents.length>0||p.accounts.length>0) && <section className="dash-box"><h2>Paper execution</h2>{p.intents.map(i=><div className="dash-row" key={i.reference+i.orderId}><b>{name(i.reference)} · {i.leg??i.side} #{i.orderId}</b>{i.arrivalAt!=null && <span>Arrival {stamp(i.arrivalAt)}</span>}<small>{i.terms?amount(i.terms.requestedBaseLots)+' requested':i.lots && amount(i.lots)+' requested'}</small></div>)}{p.accounts.map((f,i)=><div className="dash-row" key={i}><b>{name(f.reference)} · {f.leg}{f.orderId!=null?' #'+f.orderId:''}</b><span>{amount(f.filledBaseLots)} filled · ${(Number(f.quoteLots)/1e6).toFixed(2)}</span><small>${(Number(f.feeQuoteLots)/1e6).toFixed(6)} fees · {stamp(f.at)}{f.slot?' · slot '+f.slot:''} {f.reason}</small>{f.arrivalBook && <details><summary>Arrival book · available size</summary><BookLevels book={f.arrivalBook}/></details>}</div>)}</section>}</>:<p>Waiting for the worker’s first recorded packet.</p>}</>}
    </main>;
}
