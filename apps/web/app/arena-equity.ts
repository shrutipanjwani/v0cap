import type {ArenaSimulation} from '@market-reps/arena-contract';
export const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
export const money=(n:number)=>(n>0?'+':'')+usd.format(n);
export const percent=(n:number)=>(n>0?'+':'')+n.toFixed(2)+'%';
export const clock=(at:number)=>new Date(at).toISOString().slice(11,19)+' UTC';
import {ageMs} from '@market-reps/arena-contract';
export {ageMs,capital,net,negativeEquity,hasFill,paperReturn} from '@market-reps/arena-contract';
export function marks(r:ArenaSimulation,windowMs:number){
  const recent=r.equity??[],cutoff=recent[0]?.at??Infinity;
  return [...(windowMs>900000?(r.equityHistory??[]).filter(p=>p.at<cutoff).map(p=>({...p,gap:120000})):[]),
    ...recent.map(p=>({...p,gap:15000}))];
}
export function age(r:ArenaSimulation,now:number){
  const ms=ageMs(r,now);
  if(ms===null)return '–';
  return ms<60000?'<1m':ms<3600000?Math.floor(ms/60000)+'m':ms<86400000?Math.floor(ms/3600000)+'h':Math.floor(ms/86400000)+'d';
}
export function credit(r:ArenaSimulation){return [r.agent?.name,r.agent?.host,r.market].filter(Boolean).join(' · ');}
export const eventUrl=(id:string,seq:number)=>'/terminal?'+new URLSearchParams({simulation:id,sequence:String(seq)});
