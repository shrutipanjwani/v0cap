import type {ArenaSimulation} from './index.ts';
export const capital=(r:ArenaSimulation)=>r.startingCapitalUsd??r.paperSizeUsd??r.experiment?.allocation;
export function net(r:ArenaSimulation){
  if(r.markedNetUsd!==undefined)return r.markedNetUsd;
  if(!r.funding || ['Interrupted','Failed'].includes(r.status))return null;
  if(r.mode==='Continuous')return r.equity?.at(-1)?.netUsd??r.experiment?.netUsd??null;
  return r.eligible?r.pnl:null;
}
export function negativeEquity(r:ArenaSimulation){
  const amount=capital(r),result=net(r);
  return amount!=null && result!=null && amount+result<0;
}
export const hasFill=(r:ArenaSimulation)=>(r.privateScore?.hasFill ?? ((r.fills??r.trades)>0));
export function paperReturn(r:ArenaSimulation){
  if (r.privateScore) return r.privateScore.returnPct;
  const size=capital(r),value=net(r);
  return hasFill(r) && size && size>0 && value!==null ? value/size*100 : null;
}
export function ageMs(r:ArenaSimulation,now:number){
  if (r.privateScore) return r.privateScore.ageMs;
  if(!r.startedAt)return null;
  const end=r.endedAt??(['Running','Recording','Awaiting book','running'].includes(r.status)?now:r.markAt??r.observedAt);
  return end==null?null:Math.max(0,end-r.startedAt);
}
