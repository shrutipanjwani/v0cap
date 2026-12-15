'use client';
import CoinGeckoSource from './coingecko-source';
import {useEffect,useState} from 'react';
import type {ArenaSolMarket} from '@market-reps/arena-contract';
import {requestArena} from './arena-api';

const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:3});

function age(at:number,now:number){
  const seconds=Math.max(0,Math.floor((now-at)/1000));
  return seconds<60?seconds+'s ago':Math.floor(seconds/60)+'m ago';
}
export default function ArenaSolMarket(){
  const [data,setData]=useState<ArenaSolMarket>(),[now,setNow]=useState(0),[failed,setFailed]=useState(false);
  useEffect(()=>{
    const abort=new AbortController();let timer:ReturnType<typeof setTimeout>;
    async function read(){
      try{
        const next=await requestArena<ArenaSolMarket>('/api/arena/sol-market',{signal:AbortSignal.any([abort.signal,AbortSignal.timeout(8000)])});
        if(!abort.signal.aborted){setData(next);setFailed(false);}
      }catch{if(!abort.signal.aborted)setFailed(true);}
      finally{if(!abort.signal.aborted){setNow(Date.now());timer=setTimeout(read,5000);}}
    }
    void read();return ()=>{abort.abort();clearTimeout(timer);};
  },[]);
  const context=data?.context,book=data?.book;
  if(!data || (!context && !book))return null;
  const fresh=context && data.contextAvailable && !failed && now-context.at<=900000
    ? context.venues.filter(v=>v.price!==null && v.price>0 && v.lastTradeAt<=context.at && now-v.lastTradeAt<=900000) : [];
  const prices=fresh.map(v=>v.price!).sort((a,b)=>a-b);
  const median=prices.length>=3?(prices[Math.floor((prices.length-1)/2)]+prices[Math.floor(prices.length/2)])/2:null;
  const discount=failed?null:data.relativePremiumBps;
  return <section className="race-card sol-market" aria-label="SOL perpetual market">
    <div className="sol-market-data">
      <div><small>Phoenix SOL-PERP</small><strong>{book?usd.format(book.mid):'Awaiting quote'}</strong>
        <small>{failed?'Feed disconnected':book?'Midpoint · '+age(book.at,now):'Awaiting Phoenix book'}</small></div>
      <div><small><CoinGeckoSource /> perp median</small><strong>{median===null?'Unavailable':usd.format(median)}</strong>
        <small>{median!==null?prices.length+' venues · oldest trade '+age(Math.min(...fresh.map(v=>v.lastTradeAt)),now):'Awaiting fresh venue prices'}</small></div>
      <div title="Median venue perp premium minus the Phoenix mark-to-index premium"><small>Phoenix relative premium</small>
        <strong>{discount==null?'Unavailable':Math.abs(discount).toFixed(1)+' bps'}</strong>
        <small>{discount==null?'Awaiting fresh premiums':discount===0?'At the venue median':discount>0?'Below the venue median':'Above the venue median'}</small></div>
    </div>
  </section>;
}
