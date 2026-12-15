import {perpContextIntervalMs} from './continuous-feed.ts';
import {basisAt,type PhoenixBasisFrame} from './phoenix-basis.ts';
import type {ArenaSolMarket,CrossVenuePerpContext} from '@market-reps/arena-contract';
import {bidDepthSharePct,medianVenuePremium} from '@market-reps/execution/phoenix';
import type {DirectionalShadowInput} from './directional-shadow.ts';

// The public view consumes only venue observations. It never reads workspace decisions.
export function solMarketDisplay(){
  const state:ArenaSolMarket={pollIntervalMs:perpContextIntervalMs,relativePremiumBps:null,book:null,context:null,lastAttemptAt:null,contextAvailable:false,history:[]};
  let context:CrossVenuePerpContext|undefined, frame:PhoenixBasisFrame|undefined;
  function observe(event:DirectionalShadowInput,at:number){
    if(event.kind==='perp-basis') frame=event.frame;
    if(event.kind==='book-gap'){state.book=null;return;}
    if(event.kind==='cross-venue-context' && event.market==='SOL-PERP'){
      const ctx=event.context; context=ctx;
      state.lastAttemptAt=ctx.receivedAt;
      state.contextAvailable=ctx.status==='available';
      if(ctx.status==='available')state.context={at:ctx.receivedAt,venues:ctx.venues.map(({exchange,price,indexPrice,basis,fundingRate,openInterestUsd,lastTradeAt})=>({exchange,price,indexPrice,basis,fundingRate,openInterestUsd,lastTradeAt}))};
    }
    if(event.kind!=='book')return;
    const bid=event.book.bids[0]?.[0],ask=event.book.asks[0]?.[0];
    if(!(bid>0&&ask>bid)){state.book=null;return;}
    const mid=(bid+ask)/2;
    state.book={at,mid,bid,ask,bidSharePct:bidDepthSharePct(event.book)??null};
    const history=state.history;
    if(!history.length||at-history[history.length-1].at>=5000){
      history.push({at,mid});while(history.length && history[0].at<at-900000)history.shift();
    }
  }
  return {observe,snapshot:()=>{
    const now=Date.now(),local=frame && basisAt([frame],now),global=medianVenuePremium(context,now);
    return {...state,relativePremiumBps:global!==undefined && local ? global-(local.mark/local.index-1)*10000 : null};
  }};
}
