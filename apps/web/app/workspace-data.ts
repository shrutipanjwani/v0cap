import type {ArenaFillMark,BtcExperiment,LabDraft} from '@market-reps/arena-contract';

export type Variant = {
  id:string; name:string; reference:string; digest?:string; draft?:LabDraft;
  settlements:{at:number;netUsd:number}[]; controlId?:string|null; netUsd:number|null; closedNetUsd:number|null; drawdownPct?:number|null; sharpe?:number|null;
  feesUsd:number; fundingUsd:number; position:number; mark:number|null; fills:number; closed:number;
  lastDecision:string; shortfallUsd?:number|null;
};
export type Position = {
  side:string; quantity:number; entryPrice:number; opened:number; entry:number; closed?:number;
  exit?:number; netUsd:number|null; feesUsd:number;
};
export type Run = {
  id:string; market:string; status:string; error?:string; startedAt:number; at:number; capital:number;
  variants:Variant[]; btc?:BtcExperiment; graph?:object; execution:object; runtimeSha256?:string;
  missingFunding:number; history:{at:number;netUsd:number|null}[]; events:ArenaFillMark[];
  positions:Position[]; firstDifference?:number;
};
export type Workspace = {
  title:string; market:string; run:Run|null;
  runs:{id:string;startedAt:number;status:string;count:number}[];
};
export const session={Authorization:'Bearer wallet-session'};
export const cash=(n:number|null|undefined)=>n==null?'–':n.toLocaleString('en-US',{style:'currency',currency:'USD'});
export const signed=(n:number|null|undefined)=>(n!=null&&n>0?'+':'')+cash(n);
export const tone=(n:number|null|undefined)=>!n?'':n>0?'up':'down';
export const stamp=(at:number)=>new Date(at).toLocaleString('en-US',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
export const runUrl=(workspace:string,run:string,selection=0)=>'/arena?'+new URLSearchParams({workspace,run,selection:String(selection)});
export const inspectUrl=(workspace:string,run:string,selection:number,sequence?:number)=>
  '/terminal?'+new URLSearchParams({view:'signals',workspace,run,selection:String(selection),...(sequence!==undefined&&{sequence:String(sequence)})});
