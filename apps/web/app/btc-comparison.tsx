'use client';
import {btcSettings,type BtcExperiment} from '@market-reps/arena-contract';

export type BtcRow={samples?:{at:number;value:number}[];reference:string;name:string;fills:number;position:number;feesUsd:number;netUsd:number|null;shortfallUsd:number|null;lastDecision:string};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:4});
export default function BtcComparison({plan,rows}:{plan:BtcExperiment;rows:BtcRow[]}) {
  const twap=plan.preset==='twap';
  const metric=(r:BtcRow)=>twap?r.shortfallUsd:r.netUsd;
  const original=metric(rows[0]);
  return <div className="race-scroll"><table><thead><tr>{[btcSettings[plan.preset].parameter,twap?'Execution shortfall':'Marked P&L','vs. original','Fills','Position (BTC)','Fees','Latest decision'].map(c=><th key={c} scope="col">{c}</th>)}</tr></thead>
    <tbody>{rows.map((r,i)=>{
      const value=metric(r),diff=value===null||original===null?null:twap?original-value:value-original;
      return <tr key={r.reference}><th scope="row">{plan.values[i]}{i===0 && <small>Original</small>}</th><td>{value===null?'Pending':usd.format(value)}</td>
        <td>{i===0?'Baseline':diff===null?'Pending':usd.format(diff)+(twap?' saved':'')}</td><td>{r.fills}</td><td>{r.position}</td><td>{usd.format(r.feesUsd)}</td><td>{r.lastDecision}</td></tr>;
    })}</tbody></table></div>;
}
