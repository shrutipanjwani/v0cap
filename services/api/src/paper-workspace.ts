import { btcSettings, labMetrics, labSignals, labVariantRef, type ArenaFork, type LabDraft } from '@market-reps/arena-contract';
import { parseLabDraft } from './lab-authoring.ts';

type Execution = {reference:string; positionBaseLots?:string; side?:string; leg:string; filledBaseLots:string; quoteLots:string; feeQuoteLots:string; at?:number};
type Fill = Execution & {at:number; sequence:number};

// Work backwards from the exact current inventory. A truncated history must never
// turn a partial exit into a closed trade with a fabricated entry price.
export function positionHistory(fills:Fill[], decimals:number, position:number) {
  const scale=10**decimals;
  let lots=BigInt(Math.round(position*scale));
  const trades=[];
  let cash=0n,fees=0n,entries=0n,quantity=0n;
  let end=position===0 ? fills.at(-1) : undefined;
  for(let i=fills.length-1;i>=0;i--){
    const f=fills[i];
    const amount=BigInt(f.filledBaseLots);
    if(!amount)continue;
    const buy=(f.side??(f.leg==='entry'?'buy':'sell'))==='buy';
    const before=lots-(buy?amount:-amount);
    const quote=BigInt(f.quoteLots);
    cash+=buy?-quote:quote;
    fees+=BigInt(f.feeQuoteLots);
    if(f.leg==='entry'){entries+=quote;quantity+=amount;}
    if(before===0n && quantity>0n){
      trades.push({side:buy?'Long':'Short',opened:f.at,entry:f.sequence,closed:end?.at,exit:end?.sequence,
        quantity:Number(quantity)/scale,entryPrice:Number(entries)*scale/Number(quantity)/1e6,
        netUsd:end?Number(cash-fees)/1e6:null,feesUsd:Number(fees)/1e6});
      end=fills[i-1];
      cash=fees=entries=quantity=0n;
    }
    lots=before;
  }
  return trades;
}

function changeRule(base:Extract<ArenaFork,{kind:'rule'}>,value:number,index:number) {
  const draft=base.draft;
  const conditions=draft.conditions;
  const last=conditions?.at(-1);
  const rule=last?labMetrics[last.metric]:labSignals[draft.kind];
  const next:LabDraft={...draft,variantId:'variation-'+index,
    ...(last && conditions?{conditions:[...conditions.slice(0,-1),{...last,threshold:value}]}:{threshold:value})};
  const {direction,...input}=next;
  // Direction comes from the owner's frozen strategy, never from submitted input.
  parseLabDraft(input);
  if(labVariantRef(draft)===labVariantRef(next))next.variantId+='-new';
  const name=last?.metric==='cross_venue_price_dispersion_bps'?'Dispersion '+(last.operator==='lte'?'≤':'≥')+' '+value+' bps':rule.name+' · '+value+' '+rule.unit;
  return {name,draft:next};
}

export function branchPlan(base:ArenaFork,notionalUsd:number,values:number[]) {
  const original=base.kind==='btc'?base.value:base.draft.conditions?.at(-1)?.threshold??base.draft.threshold;
  if(!Array.isArray(values)||values.length>5||!values.every(Number.isFinite)||new Set([original,...values]).size!==values.length+1)
    throw Error('Choose up to five distinct values different from the original.');
  if(base.kind==='btc'){
    const setting=btcSettings[base.preset];
    if(values.some(n=>!Number.isSafeInteger(n)||n<setting.min||n>setting.max))
      throw Error('Choose whole numbers from '+setting.min+' to '+setting.max+'.');
    return {variants:[],btc:{market:'BTC-PERP' as const,preset:base.preset,notionalUsd,values:[original,...values],runtimeSha256:base.runtimeSha256}};
  }
  return {variants:[{name:base.label,draft:base.draft},...values.map((value,i)=>changeRule(base,value,i+1))]};
}
