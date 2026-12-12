import type { ArenaMarket } from '@market-reps/arena-contract';

export const connectionKey = (market: ArenaMarket) => market === 'SOL-PERP' ? 'v0cap.thesis.v1'
  : market === 'BTC-PERP' ? 'v0cap.thesis.btc.v1' : 'v0cap.thesis.' + market + '.v1';
type DeviceWorkspace={id:string;title:string;market:ArenaMarket;token:string;seen:number};
export function deviceWorkspaces():DeviceWorkspace[]{
  return Object.keys(localStorage).filter(k=>k.startsWith('v0cap.saved.')).flatMap(k=>{
    try{return [JSON.parse(localStorage.getItem(k)!) as DeviceWorkspace];}catch{return [];}
  });
}
export function rememberWorkspace(row:DeviceWorkspace){
  if(row.token!=='wallet-session')localStorage.setItem('v0cap.saved.'+row.id,JSON.stringify(row));
}
