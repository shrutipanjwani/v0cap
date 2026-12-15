import type {ArenaSimulation} from '@market-reps/arena-contract';
export const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
export const money=(n:number)=>(n>0?'+':'')+usd.format(n);
export const percent=(n:number)=>(n>0?'+':'')+n.toFixed(2)+'%';
export const clock=(at:number)=>new Date(at).toISOString().slice(11,19)+' UTC';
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
export const hasFill=(r:ArenaSimulation)=>(r.fills??r.trades)>0;
export function paperReturn(r:ArenaSimulation){
  const size=capital(r),value=net(r);
  return hasFill(r) && size && size>0 && value!==null ? value/size*100 : null;
}
export function marks(r:ArenaSimulation,windowMs:number){
  const recent=r.equity??[],cutoff=recent[0]?.at??Infinity;
  return [...(windowMs>900000?(r.equityHistory??[]).filter(p=>p.at<cutoff).map(p=>({...p,gap:120000})):[]),
    ...recent.map(p=>({...p,gap:15000}))];
}
export function ageMs(r:ArenaSimulation,now:number){
  if(!r.startedAt)return null;
  const end=r.endedAt??(['Running','Recording','Awaiting book','running'].includes(r.status)?now:r.markAt??r.observedAt);
  return end==null?null:Math.max(0,end-r.startedAt);
}
export function age(r:ArenaSimulation,now:number){
  const ms=ageMs(r,now);
  if(ms===null)return '–';
  return ms<60000?'<1m':ms<3600000?Math.floor(ms/60000)+'m':ms<86400000?Math.floor(ms/3600000)+'h':Math.floor(ms/86400000)+'d';
}
export function credit(r:ArenaSimulation){return [r.agent?.name,r.agent?.host,r.market].filter(Boolean).join(' · ');}
export const eventUrl=(id:string,seq:number)=>'/terminal?'+new URLSearchParams({simulation:id,sequence:String(seq)});
