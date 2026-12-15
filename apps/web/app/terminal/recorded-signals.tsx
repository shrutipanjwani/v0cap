import Link from 'next/link';
import {buildPhoenixStrategyGraph} from '@market-reps/execution/phoenix/strategy-graph';
import {labVariantRef} from '@market-reps/arena-contract';
import {recorded,recordedEvents,clock} from '../recorded-discovery';
import PairedDecision from '../paired-decision';
import SignalGraph from './signal-graph';

export default function RecordedSignals({decision}:{decision?:string}){
  const windows=recorded.comparisons.filter(w=>w.at!=null);
  const pair=windows.find(w=>String(w.at)===decision)??windows.find(w=>w.at===recordedEvents[0]?.at)??windows[0];
  if(!pair)return <p>No recorded decision windows.</p>;
  const graph=buildPhoenixStrategyGraph(pair.sides.map(s=>s.variant.draft));
  return <main className="dash-page signals"><header className="signal-title"><div><small>Recorded Phoenix tape · SOL-PERP</small><h1>Momentum and basis filter</h1></div></header>
    <nav className="signal-windows" aria-label="Recorded decisions">{windows.map(w=><Link key={w.at} aria-current={w===pair?'step':undefined} href={'/terminal?view=signals&decision='+w.at}>{clock(w.at!)}</Link>)}</nav>
    {graph && <SignalGraph graph={graph} names={pair.sides.map(s=>({name:s.variant.name,reference:labVariantRef(s.variant.draft)}))}/>}
    <PairedDecision key={pair.at} pair={pair} instrument={recorded.instrument} notionalUsd={recorded.notionalUsd} context={recorded.context}/></main>;
}
