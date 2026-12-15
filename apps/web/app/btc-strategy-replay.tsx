'use client';
import Link from 'next/link';
import {useEffect, useState} from 'react';
import AgentEntry from './agent-entry';
import BtcComparison,{type BtcRow} from './btc-comparison';
import {btcSettings,type BtcExperiment,type ArenaFork} from '@market-reps/arena-contract';
import {requestArena} from './arena-api';
import {replayMoney, type BtcReplayPreset} from './btc-replay-presets';

type Schedule = {shortfallUsd:number|null; feesUsd:number; filledLots:string; terms:{quantityLots:string}};
type Execution = {immediate:Schedule; twap:Schedule};
type PaperRun = {fills:number; feesUsd:number; markedPnlBeforeFundingUsd:number|null; positionLots:string; baseLotsDecimals:number};

async function replay(preset:BtcReplayPreset['preset'], signal:AbortSignal) {
  const post = (body:object) => ({method:'POST', signal, headers:{'Content-Type':'application/json',Authorization:'Bearer wallet-session'}, body:JSON.stringify(body)});
  if (preset === 'twap') {
    const run = await requestArena<Execution>('/api/paper/compare-execution', post({slices:5}));
    return {
      columns:['Schedule','Execution shortfall incl. fees','Fees','Filled / requested lots'],
      rows:([['Immediate',run.immediate],['Five slices',run.twap]] as const).map(([label,schedule])=>{
        return [label, replayMoney(schedule.shortfallUsd), replayMoney(schedule.feesUsd), schedule.filledLots+' / '+schedule.terms.quantityLots];
      }),
    };
  }
  const run = await requestArena<PaperRun>('/api/paper/strategy-run', post({preset}));
  return {
    columns:['Fills','Final position (BTC)','Fees','Marked P&L before funding'],
    rows:[[String(run.fills), String(Number(run.positionLots)/10**run.baseLotsDecimals), replayMoney(run.feesUsd), replayMoney(run.markedPnlBeforeFundingUsd)]],
  };
}

export function SizedReplay({strategy,fork}:{strategy:BtcReplayPreset;fork?:Extract<ArenaFork,{kind:'btc'}>}) {
  const [size,setSize]=useState('1000'),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [receipt,setReceipt]=useState<{plan:BtcExperiment;summary:{variants:BtcRow[]}}>();
  async function run(){
    setBusy(true);setError('');setReceipt(undefined);
    try{
      const plan={market:'BTC-PERP',preset:strategy.preset,notionalUsd:Number(size),values:fork?[...new Set([btcSettings[strategy.preset].values[0],fork.value])]:btcSettings[strategy.preset].values,...(fork && {runtimeSha256:fork.runtimeSha256})};
      setReceipt(await requestArena('/api/arena/btc-replay',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer wallet-session'},body:JSON.stringify(plan)}));
    }catch(e){setError(e instanceof Error?e.message:'Replay unavailable.');}finally{setBusy(false);}
  }
  return <><form className="race-filters" onSubmit={e=>{e.preventDefault();void run();}}>
    <label>{strategy.preset==='grid'?'Inventory budget per strategy ($)':'Paper size per strategy ($)'} <input type="number" min=".01" step=".01" required disabled={busy} value={size} onChange={e=>{setSize(e.target.value);setReceipt(undefined);}}/></label>
    <button disabled={busy}>{busy?'Replaying…':fork?'Replay fork at my size':'Replay original + five variations'}</button></form>
    {error && <p role="alert">{error}</p>}
    {receipt && <><section className="race-card"><header><h2>At your size · ${receipt.plan.notionalUsd.toLocaleString()} each</h2></header>
      <BtcComparison rows={receipt.summary.variants} plan={receipt.plan}/></section>
      <AgentEntry key={JSON.stringify(receipt.plan)} label="Run these variations with my agent" initialIdea={'Run my '+strategy.name+' replay and its selected settings on live Phoenix in my private Arena. Use this exact paper experiment: '+JSON.stringify(receipt.plan)+'. Return the private Arena link.'}/></>}
  </>;
}

export default function BtcStrategyReplay({strategy}:{strategy:BtcReplayPreset}) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof replay>>>();
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  useEffect(()=>{
    const controller = new AbortController();
    setResult(undefined);
    setError('');
    replay(strategy.preset, controller.signal)
      .then(value=>{if (!controller.signal.aborted) setResult(value);})
      .catch(cause=>{if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Replay unavailable.');});
    return ()=>controller.abort();
  }, [strategy.preset,attempt]);

  return <main className="arena-discover catalog-replay"><Link href="/strategies">‹ Strategies</Link>
    <header className="catalog-head"><small>BTC-PERP · {strategy.family}</small><h1>{strategy.name}</h1><p>{strategy.description}</p></header>
    <section className="race-card"><header><h2>Recorded paper results</h2></header>
      {error ? <p role="alert">{error} <button onClick={()=>retry(n=>n+1)}>Retry</button></p>
        : !result ? <p role="status">Replaying the Phoenix tape…</p>
        : <div className="race-scroll"><table><thead><tr>{result.columns.map(column=><th key={column} scope="col">{column}</th>)}</tr></thead>
          <tbody>{result.rows.map(row=><tr key={row[0]}>{row.map((cell,i)=><td key={result.columns[i]}>{cell}</td>)}</tr>)}</tbody></table></div>}
    </section><SizedReplay strategy={strategy}/></main>;
}
