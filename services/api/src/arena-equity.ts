import type {ArenaFillMark} from '@market-reps/arena-contract';

type Mark={at:number;netUsd:number|null};
type Account={reference:string;netUsd:number|null;position:number;positionValueUsd?:number|null};
type Changes={accounts:readonly {reference:string;filledBaseLots:string;quoteLots?:string;feeQuoteLots?:string;leg?:string;side?:string}[];
  funding:readonly {reference:string;paymentQuoteLots:string}[]};

export function equityRecord() {
  return {recent:[] as Mark[],minutes:[] as Mark[],events:[] as ArenaFillMark[],tradeCashQuoteLots:"0",positionValueUsd:null as number|null,peakNet:0,drawdownPct:0,
    hourly:[] as {hour:number;equity:number}[],lastAt:0};
}
export type EquityRecord=ReturnType<typeof equityRecord>;
export type EquityBook=Record<string,EquityRecord>;

// Work in ledger dollars until presentation. Starting capital stays fixed when order size changes.
export function observeEquity(book:EquityBook,rows:Account[],capital:number,at:number,sequence:number,changes:Changes) {
  for(const row of rows){
    const record=book[row.reference]??=equityRecord();
    record.positionValueUsd=row.positionValueUsd??(row.position===0?0:null);
    const net=row.netUsd;
    const sample={at,netUsd:net};
    if(record.recent.at(-1)?.at===at)record.recent.pop();
    record.recent.push(sample);
    while(record.recent.length>800 || record.recent[0].at<at-900000)record.recent.shift();
    const minute=Math.floor(at/60000);
    const prev=record.minutes.at(-1);
    if(prev && Math.floor(prev.at/60000)===minute){
      if(prev.netUsd!==null)record.minutes[record.minutes.length-1]=sample;
    }else record.minutes.push(sample);
    while(record.minutes[0].at<at-86400000)record.minutes.shift();
    if(net!==null && capital>0){
      record.peakNet=Math.max(record.peakNet,net);
      record.drawdownPct=Math.min(record.drawdownPct,100*(net-record.peakNet)/(capital+record.peakNet));
      const hour=Math.floor(at/3600000);
      if(at%3600000<10000 && record.hourly.at(-1)?.hour!==hour)record.hourly.push({hour,equity:capital+net});
      while(record.hourly.length && record.hourly[0].hour<hour-720)record.hourly.shift();
    }
    for(const fill of changes.accounts){
      if(fill.reference!==row.reference || BigInt(fill.filledBaseLots)<=0n)continue;
      const buy=(fill.side??(fill.leg==='entry'?'buy':'sell'))==='buy';
      record.tradeCashQuoteLots=String(BigInt(record.tradeCashQuoteLots)+(buy?-1n:1n)*BigInt(fill.quoteLots??0));
      record.events.push({at,sequence,kind:fill.leg==='exit'?'Exit fill':'Entry fill',netUsd:net,
        feeUsd:Number(fill.feeQuoteLots??0)/1e6,turnoverUsd:Number(fill.quoteLots??0)/1e6});
    }
    for(const funding of changes.funding)if(funding.reference===row.reference && BigInt(funding.paymentQuoteLots)!==0n)
      record.events.push({at,sequence,kind:'Funding',netUsd:net,paymentUsd:Number(funding.paymentQuoteLots)/1e6});
    if(record.events.length>256)record.events.splice(0,record.events.length-256);
    record.lastAt=at;
  }
}
export function hourlySharpe(record:EquityRecord,closed:number){
  const points=record.hourly;
  if(closed<20 || points.length<49)return null;
  const returns:number[]=[];
  for(let i=1;i<points.length;i++){
    if(points[i-1].equity<=0 || points[i].hour!==points[i-1].hour+1){returns.length=0;continue;}
    returns.push(points[i].equity/points[i-1].equity-1);
  }
  if(returns.length<48 || record.lastAt/3600000-points.at(-1)!.hour>=2)return null;
  const mean=returns.reduce((a,b)=>a+b,0)/returns.length;
  const variance=returns.reduce((sum,r)=>sum+(r-mean)**2,0)/(returns.length-1);
  return variance>0 ? mean/Math.sqrt(variance)*Math.sqrt(365*24) : null;
}
