'use client';
import Link from 'next/link';
import type {ArenaSimulation,ArenaDecision} from '@market-reps/arena-contract';
import {usePublicList} from './use-public-list';
import {clock} from './recorded-discovery';
import {PublicArena} from './live-arena';
import StrategyCatalog from './strategy-catalog';
import './arena-live.css';

export default function Discovery({tab='simulations',initial,cohort}:{cohort?:string;tab?:'simulations'|'strategies';initial?:ArenaSimulation[]}) {
  if(tab==='simulations')return <PublicArena initial={initial} cohort={cohort}/>;
  return <main className="discovery-shell arena-discover"><nav className="race-tabs" aria-label="Discovery">
    <Link href="/arena">Arena</Link>
    <Link href="/strategies" aria-current={tab==='strategies'?'page':undefined}>Strategies</Link></nav>
    <StrategyCatalog/></main>;
}
const day=(at:number)=>new Date(at).toISOString().slice(0,10);
export function SharedDecision({id,sequence}:{id:string;sequence:number}) {
  const {items,failed} = usePublicList<ArenaDecision>('/api/arena/decisions?'+new URLSearchParams({simulation:id,sequence:String(sequence)}));
  const item=items.find(e=>e.sequence===sequence);
  return <section id="decision-window" className="shared-window"><h2>Decision window</h2>{item ? <><time>{day(item.at)} · {clock(item.at)}</time>
    {item.readings.map(r=><p key={r.id}><b>{r.label} · {r.action}</b> {r.reason}</p>)}</> : <p>{failed?'Decision unavailable.':'No shared decision loaded at this window.'}</p>}</section>;
}
