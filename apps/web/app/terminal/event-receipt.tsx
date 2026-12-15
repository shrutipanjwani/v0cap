import CoinGeckoSource from '../coingecko-source';
import BookLevels from './book-levels';
import Link from 'next/link';
import type {ArenaEventReceipt} from '@market-reps/arena-contract';
import {clock,money,usd} from '../arena-equity';
import '../arena-live.css';

export default async function EventReceipt({id,sequence}:{id:string;sequence:string}){
  let receipt:ArenaEventReceipt|undefined;
  if(/^[a-f0-9]{24}$/.test(id)&&/^\d{1,16}$/.test(sequence)){
    try{
      const response=await fetch(new URL('/api/arena/simulations/'+id+'/events/'+sequence,process.env.MARKET_REPS_API_URL||'http://127.0.0.1:8080'),{cache:'no-store',signal:AbortSignal.timeout(5000)});
      if(response.ok)receipt=await response.json();
    }catch{}
  }
  return <><Link href={'/arena?simulation='+encodeURIComponent(id)}>Back to simulation</Link>{receipt?<section className="race-card run-equity">
    <h1>{receipt.label}</h1><p>{receipt.market} · {clock(receipt.at)} · Packet {sequence}</p>
    {receipt.events.map((e,i)=><p key={i}><strong>{e.kind}</strong> · {e.turnoverUsd!=null?usd.format(e.turnoverUsd)+' filled · '+usd.format(e.feeUsd??0)+' fees':money(e.paymentUsd??0)}</p>)}
    {receipt.decision && <><h2>{receipt.decision.action}</h2><p>{receipt.decision.observedBps!=null?receipt.decision.observedBps.toFixed(2)+' bps observed · ':''}{receipt.decision.limitBps} bps allowed</p><p>{receipt.decision.slot?'Phoenix slot '+receipt.decision.slot:''}{receipt.decision.snapshotAgeMs!=null?<> · <CoinGeckoSource /> snapshot {Math.round(receipt.decision.snapshotAgeMs/1000)}s old</>:null}</p></>}
    {receipt.book && <div className="signals"><h2>Packet book · slot {receipt.book.slot}</h2><BookLevels book={receipt.book}/></div>}</section>:<p>Public event unavailable.</p>}</>;
}
