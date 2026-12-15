import type { PacketUpdate } from '@market-reps/arena-contract';
import {btcSettings,type BtcExperiment} from '@market-reps/arena-contract';
import {cappedPrice,midpoint,paperTwapExecution,runnerPresets,startPhoenixRunner,type MakerEvent,type RunnerSpec,type RunnerMarket,type ExecutionFrame,type PaperParent} from '@market-reps/execution/phoenix';
import type {DirectionalShadowInput,PairWindow} from './directional-shadow.ts';

type Side='buy'|'sell';
function runnerSpec(plan:BtcExperiment,value:number,lots:number):RunnerSpec {
  if(plan.preset==='grid') return {...runnerPresets.grid,lots:Math.floor(lots/3),maxInventoryLots:lots,spacingTicks:value};
  if(plan.preset==='ema') return {...runnerPresets.ema,lots,rule:{...runnerPresets.ema.rule,slow:value}};
  if(plan.preset==='rsi') return {...runnerPresets.rsi,lots,rule:{...runnerPresets.rsi.rule,enterAbove:value}};
  throw Error('TWAP uses a parent order.');
}
function changes(){
  return {decisions:[] as {reference:string;at:number;action:string}[],intents:[] as {reference:string;side:Side;orderId:string;lots:string;price:string}[],
    accounts:[] as {reference:string;at:number;side:Side;leg:string;filledBaseLots:string;positionBaseLots:string;quoteLots:string;feeQuoteLots:string}[],
    funding:[] as {reference:string;paymentQuoteLots:string}[],windows:[] as PairWindow[]};
}
export function btcAccount(plan:BtcExperiment,rules:RunnerMarket,startedAt:number,digests:string[]) {
  const scale=10**rules.baseLotsDecimals, isTwap=plan.preset==='twap';
  let lastAt=startedAt, lastBookAt:number|null=null, mid:number|null=null, seq=0, sized=false, feedReady=false;
  let firstMid=0;
  let firstSlot:number|null=null, parent:PaperParent|undefined, frames:ExecutionFrame[]=[], completed=false,gaps=0;
  const settled=new Set<number>();
  const rows=plan.values.map((value,i)=>({name:btcSettings[plan.preset].parameter+' · '+value,reference:digests[i],value,
    runner:undefined as ReturnType<typeof startPhoenixRunner>|undefined, cash:0n,fees:0n,funding:0n,position:0n,closedNet:0n,closed:0,fills:0,
    inventory:[] as {at:number;position:bigint}[],lastDecision:'Awaiting first Phoenix book',shortfallUsd:null as number|null,
    schedule:undefined as ReturnType<typeof paperTwapExecution>|undefined,
    cursor:{frame:-1,published:[],available:[]} as Parameters<ReturnType<typeof paperTwapExecution>['execute']>[1],
    slices:[] as ReturnType<ReturnType<typeof paperTwapExecution>['execute']>['result'][],
    samples:[] as {at:number;value:number}[],curve:[0],filledLots:0n}));
  type Row=typeof rows[number];
  let updates:PacketUpdate[]=[];
  let delta=changes(),sampleAt=startedAt,interval=60000;
  function decision(row:Row,at:number,action:string){row.lastDecision=action;delta.decisions.push({reference:row.reference,at,action});}
  function fill(row:Row,at:number,side:Side,qty:bigint,quote:bigint,fee:bigint){
    const reducing=side==='buy'?row.position<0n:row.position>0n;
    row.position+=side==='buy'?qty:-qty;row.cash+=side==='buy'?-quote:quote;row.fees+=fee;row.fills++;row.filledLots+=qty;
    row.inventory.push({at,position:row.position});
    if(row.position===0n){row.closed++;row.closedNet=row.cash-row.fees;}
    delta.accounts.push({reference:row.reference,at,side,leg:reducing?'exit':'entry',filledBaseLots:String(qty),positionBaseLots:String(row.position),quoteLots:String(quote),feeQuoteLots:String(fee)});
  }
  function initialize(event:Extract<MakerEvent,{kind:'book'}>,price:bigint){
    sized=true; firstSlot=event.book.slot;firstMid=Number(price)/1e6;
    const quantity=Number(BigInt(Math.floor(plan.notionalUsd*1e6))*BigInt(scale)/price);
    const minLots=isTwap?Math.max(...plan.values):plan.preset==='grid'?3:1;
    if(!Number.isSafeInteger(quantity)||quantity<minLots||quantity>1e9){
      for(const row of rows)decision(row,event.at,'Size outside the lot range for this comparison');completed=true;return;
    }
    if(isTwap){
      parent={market:'BTC-PERP',signalHash:digests[0],tapeHash:digests[0],start:event.at,deadline:event.at+30000,latencyMs:250,side:'buy',quantityLots:String(quantity),
        capQuoteLots:String(cappedPrice(price,8,BigInt(rules.tickSize)*BigInt(scale),'buy')),slices:5,bookMaxAgeMs:1000,tickSize:rules.tickSize,baseLotsDecimals:rules.baseLotsDecimals,takerFee:rules.takerFee};
      for(const row of rows){row.schedule=paperTwapExecution({...parent,slices:row.value},frames);decision(row,event.at,'Parent buy started');}
      return;
    }
    for(const row of rows){
      row.runner=startPhoenixRunner(rules,runnerSpec(plan,row.value,quantity),row.reference,entry=>{
        updates.push({...entry,reference:row.reference});
        if(entry.action==='execution')fill(row,entry.at,entry.side as Side,BigInt(String(entry.lots)),BigInt(String(entry.turnoverAtoms)),BigInt(String(entry.feeAtoms)));
        if(entry.action==='intent'){
          delta.intents.push({reference:row.reference,orderId:entry.orderId!,side:entry.side as Side,lots:String(entry.requestedBaseLots),price:String(entry.limitPriceQuoteLotsPerUnit)});
          decision(row,entry.at,String(entry.side)+' order');
        }
        if(entry.action==='grid-anchored'||(entry.action==='bar-close'&&entry.signal))decision(row,entry.at,entry.signal?String(entry.signal)+' signal':'Grid anchored');
      },entry=>updates.push({...entry,reference:row.reference}));
      if(feedReady)row.runner.ingest({sequence:1,receivedAt:event.at,event:{kind:'ready',at:event.at}});
    }
    seq=feedReady?1:0;
  }
  let sampleDue=startedAt;
  const readings:{at:number;sequence:number;readings:{reference:string;reason:string;action:string}[]}[]=[];
  const unsettled=()=>isTwap?0:Math.max(0,Math.floor(lastAt/3600000)-Math.floor(startedAt/3600000)-settled.size);
  const marked=(r:Row)=>unsettled()>0||r.position!==0n&&(mid===null||lastBookAt===null||lastAt-lastBookAt>1000)?null:
    Number(r.cash-r.fees+r.funding)/1e6+Number(r.position)/scale*(mid??0);
  function ingest(event:MakerEvent){
    updates=[];lastAt=event.at;
    if(event.kind==='ready')feedReady=true;
    if(event.kind==='fill-gap')feedReady=false;
    if(event.kind==='book-gap'){lastBookAt=null;mid=null;gaps++;}
    if(event.kind==='book'){
      const book=event.book,price=midpoint(book);
      if(price && book.bids[0][0]<book.asks[0][0] && (book.transport!=='http'||(book.requestedAt<=event.at && event.at-book.requestedAt<=1000))){
        lastBookAt=event.at;mid=Number(price)/1e6;
        if(!sized)initialize(event,price);
      }else{lastBookAt=null;mid=null;event={kind:'book-gap',at:event.at};}
    }
    if(!sized||completed)return;
    if(!isTwap){
      seq++;
      for(const row of rows)row.runner!.ingest({sequence:seq,receivedAt:event.at,event});
    }else if(parent){
      if(event.at<=parent.deadline && (event.kind==='book'||event.kind==='book-gap'))frames.push({at:event.at,book:event.kind==='book'?event.book:null});
      // Consume every arrival only after the feed passes its time, including equal-time book packets.
      for(const row of rows){
        while(row.slices.length<row.value){
          const index=row.slices.length, arrival=parent.start+Math.floor(30000*index/row.value)+parent.latencyMs;
          if(arrival>=event.at)break;
          const {result:slice,cursor}=row.schedule!.execute(index,row.cursor);
          const key={reference:row.reference,orderId:'slice-'+(index+1)};
          updates.push({...key,at:slice.decisionAt,action:'slice scheduled',side:'buy',requestedLots:slice.requestedLots,capQuoteLots:parent.capQuoteLots},
            {...key,at:slice.arrivalAt,action:'slice result',...slice});
          row.cursor=cursor;row.slices.push(slice);
          if(BigInt(slice.filledLots))fill(row,slice.arrivalAt,'buy',BigInt(slice.filledLots),BigInt(slice.turnoverAtoms),BigInt(slice.feeAtoms));
          decision(row,slice.arrivalAt,'Slice '+(index+1)+' of '+row.value+' · '+slice.reason);
        }
        if(event.at>=parent.deadline){
          row.shortfallUsd=row.schedule!.report(row.reference,row.slices).shortfallUsd;
          decision(row,event.at,'Schedule complete');
        }
      }
      if(event.at>=parent.deadline){completed=true;frames.length=0;}
    }
    if(event.at>=sampleDue || completed){
      for(const r of rows){
        const value=isTwap?(r.shortfallUsd??(Number(-r.cash+r.fees)/1e6-Number(r.position)/scale*firstMid)):marked(r);
        if(value!==null){r.samples.push({at:event.at,value});if(r.samples.length>240)r.samples.shift();}
      }
      sampleDue=event.at+(isTwap?250:5000);
    }
    if(event.at>=sampleAt){
      for(const row of rows)row.curve.push(Number(row.closedNet+row.funding)/1e6);
      if(rows[0].curve.length>=256){for(const row of rows)row.curve=row.curve.filter((_,i)=>i%2===0);interval*=2;}
      sampleAt=event.at+interval;
    }
  }
  function apply(event:DirectionalShadowInput,received:number){
    updates=[];delta=changes();const at=Math.max(lastAt,received);lastAt=at;
    if(event.kind==='funding'&&!isTwap&&event.effectiveAt>startedAt&&!settled.has(event.effectiveAt)){
      settled.add(event.effectiveAt);
      for(const row of rows){
        const previous=row.inventory.filter(p=>p.at<event.effectiveAt).at(-1);
        const held=previous?.position??0n;
        if(!unsettled())row.inventory=[...(previous?[previous]:[]),...row.inventory.filter(p=>p.at>=event.effectiveAt)];
        const payment=-held*BigInt(event.rateQuoteLotsPerBaseLot);row.funding+=payment;
        delta.funding.push({reference:row.reference,paymentQuoteLots:String(payment)});
      }
    }
    if(event.kind==='perp-flow'){
      const f=event.frame;
      if(f.kind==='fills')ingest({kind:'fills',at,fills:f.fills});
      else ingest({kind:f.kind==='ready'||f.kind==='pulse'?f.kind:'fill-gap',at});
    }else if(event.kind==='book')ingest(at-received>1000?{kind:'book-gap',at}:{kind:'book',at,book:event.book});
    else if(event.kind==='book-gap'||event.kind==='timer'||event.kind==='end')ingest({kind:event.kind,at});
    for(const d of delta.decisions){
      let group=readings.at(-1);
      if(!group||group.at!==d.at){group={at:d.at,sequence:seq,readings:[]};readings.push(group);}
      group.readings.push({reference:d.reference,reason:d.action,action:''});
    }
    if(readings.length>120)readings.splice(0,readings.length-120);
    return delta;
  }
  function summary(){
    const missingFunding=unsettled();
    return {lastAt,lastBookAt,bookAvailable:mid!==null,gaps,missingFunding,firstSlot,completed,readings:[...readings].sort((a,b)=>a.at-b.at),variants:rows.map(r=>({
      name:r.name,reference:r.reference,samples:r.samples,position:Number(r.position)/scale,fills:r.fills,filledLots:String(r.filledLots),closed:r.closed,skips:0,
      lastDecision:r.lastDecision,shortfallUsd:r.shortfallUsd,closedNetUsd:Number(r.closedNet+r.funding)/1e6,
      netUsd:missingFunding?null:marked(r),positionValueUsd:r.position===0n?0:marked(r)===null?null:Number(r.position)/scale*mid!,
      fundingUsd:Number(r.funding)/1e6,feesUsd:Number(r.fees)/1e6,curve:[...r.curve]}))};
  }
  return {apply,trace:()=>updates,ingest,summary,isComplete:()=>completed,checkpoint:()=>null};
}
