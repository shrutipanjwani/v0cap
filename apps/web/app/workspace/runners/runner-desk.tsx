'use client';

import { useState } from 'react';
import { requestArena } from '../../arena-api';

const choices = {
  grid: ['Price grid','Rest three bids and three asks, two ticks apart. Requote a filled level one step back. Inventory cap: 0.003 BTC.'],
  ema: ['EMA crossover','Buy when the 3-bar average crosses above the 7-bar average. Sell the open position on a downward cross.'],
  rsi: ['RSI recovery','Buy when 5-bar RSI crosses above 30. Sell the open position when it crosses above 70.'],
};
type Pick = keyof typeof choices;
type Report = {runId:string; ledgerHash:string; orders:number; fills:number; positionLots:string; feesUsd:number;
  markedPnlBeforeFundingUsd:number|null; baseLotsDecimals:number; trace:{at:number;action:string; side?:string; lots?:string;
    turnoverAtoms?:string; feeAtoms?:string; reason?:string; signal?:string; value?:number; enter?:number; exit?:number}[]};
const usd=(value:number|null)=>value===null?'Unavailable':value.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:4});
const clock=(at:number)=>new Date(at).toISOString().slice(11,23);
export default function RunnerDesk() {
  const [choice,setChoice]=useState<Pick>('grid'),[result,setResult]=useState<Report|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  async function run() {
    setBusy(true); setError('');
    try {setResult(await requestArena<Report>('/api/paper/strategy-run',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({preset:choice})}));}
    catch(cause){setError(cause instanceof Error?cause.message:'Replay unavailable.');}
    finally{setBusy(false);}
  }
  const events=result?.trace.filter(row=>row.action==='execution');
  return <article className="fill-round"><header className="fill-heading"><p className="fill-context">BTC-PERP / Phoenix / Paper</p>
    <h1>Strategy runners</h1><p>Run a price grid or an indicator rule on the same recorded minute of BTC trading.</p></header>
    <div className="fill-toolbar"><div role="group" aria-label="Strategy" className="mode-control">{(Object.keys(choices) as Pick[]).map(key=>
      <button key={key} disabled={busy} aria-pressed={key===choice} onClick={()=>{setChoice(key);setResult(null);setError('');}}>{choices[key][0]}</button>)}</div></div>
    <section className="fill-widget"><div className="fill-selection"><strong>{choices[choice][1]}</strong>
      <p>{choice==='grid'?'Maker fills require a public trade through the resting price.':'Uses completed one-second midpoint bars. Orders cross up to 8 bps from the decision midpoint.'} Each order is 0.001 BTC.</p></div></section>
    <div className="exec-controls"><button disabled={busy} onClick={()=>void run()}>{busy?'Replaying…':'Run paper replay'}</button></div>
    {error&&<p role="alert">{error}</p>}
    {result&&<><div className="exec-results" aria-live="polite"><table><thead><tr><th>Marked P&L¹</th><th>Ending BTC</th><th>Fills</th><th>Orders</th><th>Fees</th></tr></thead>
      <tbody><tr><th>{usd(result.markedPnlBeforeFundingUsd)}</th><td>{(Number(result.positionLots)/10**result.baseLotsDecimals).toFixed(4)}</td><td>{result.fills}</td><td>{result.orders}</td><td>{usd(result.feesUsd)}</td></tr></tbody></table></div>
      <p className="exec-note">¹ Includes trading fees. Open inventory is marked at the final fresh midpoint. Funding is excluded.</p>
      <section className="fill-widget fill-book"><header><h2>Modeled fills</h2><small>UTC</small></header><table><thead><tr><th>Time</th><th>Side</th><th>Fill price</th><th>BTC</th><th>Fee</th></tr></thead>
        <tbody>{events?.map((row,i)=><tr key={i}><td>{clock(row.at)}</td><td>{row.side}</td><td>{usd(Number(row.turnoverAtoms)*10**result.baseLotsDecimals/Number(row.lots)/1e6)}</td><td>{(Number(row.lots)/10**result.baseLotsDecimals).toFixed(4)}</td><td>{usd(Number(row.feeAtoms)/1e6)}</td></tr>)}</tbody></table>
        {events?.length===0&&<p className="fill-book-age">No modeled fills on this tape.</p>}</section>
      <footer className="fill-footer"><details><summary>Inspect decision ledger</summary><dl>{result.trace.map((row,i)=><div key={i}><dt>{clock(row.at)} · {row.action}</dt>
        <dd>{row.reason??(row.action==='bar-close'?row.value===undefined?'Indicator warming up':row.value.toFixed(4)+' · '+(row.signal??'hold'):row.side??'Recorded')}</dd></div>)}
        <dt>Ledger fingerprint</dt><dd>{result.ledgerHash}</dd></dl></details></footer></>}
  </article>;
}
