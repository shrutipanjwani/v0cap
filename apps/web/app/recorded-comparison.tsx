import CoinGeckoSource from './coingecko-source';
import Link from 'next/link';
import PairedDecision from './paired-decision';
import { recorded, comparisonPath, recordedPath, recordedEvents, currency, clock } from './recorded-discovery';

export function RoundPlot() {
  const [control, challenger] = recorded.variants;
  const values = [...control.cumulativeUsd, ...challenger.cumulativeUsd, 0];
  const hi = Math.max(...values), span = Math.max(1,hi - Math.min(...values));
  const y = (value:number) => 10 + 80*(hi-value)/span;
  return <svg className="round-plot" viewBox="0 0 300 102" preserveAspectRatio="none" role="img" aria-label="Realized paper results across nine recorded windows">
    {[10,50,90].map(h => <path key={h} d={'M 0 '+h+' H 300'} stroke="#37373a" strokeDasharray="3 5"/>)}
    {recorded.variants.map((v,i) => <path key={v.name} d={v.cumulativeUsd.map((value,j) => j ? 'H '+(j*299/(v.cumulativeUsd.length-1))+' V '+y(value) : 'M 0 '+y(value)).join(' ')}
      fill="none" stroke={i ? '#bbbcc5' : '#dc8596'} strokeWidth="2" vectorEffect="non-scaling-stroke"/>)}
  </svg>;
}

export default function RecordedComparison({decision}:{decision?:string}) {
  const index = recorded.comparisons.findIndex(w => w.at === Number(decision));
  const pair = recorded.comparisons[index];
  const divergence = recordedEvents.find(e=>e.at===pair?.at);
  return <main className="discovery-shell recorded-view">
    <Link className="back-link" href="/arena">‹ Arena</Link>
    <header className="discovery-title"><div><small>Recorded replay · {recorded.instrument.symbol}</small><h1>Momentum vs. basis filter</h1></div></header>
    {pair ? <><div className="recorded-controls"><Link href={comparisonPath}>Full run</Link>
      <Link href={'/terminal?view=signals&decision='+pair.at}>Inspect in Terminal</Link><span>Window {index+1} of {recorded.comparisons.length}</span>
      {index>0 && <Link href={recordedPath(recorded.comparisons[index-1].at!)}>Previous</Link>}
      {index+1<recorded.comparisons.length && <Link href={recordedPath(recorded.comparisons[index+1].at!)}>Next</Link>}
    </div>
    {divergence && <article className="recorded-decision"><small>{clock(divergence.at)} · Phoenix slot {pair.book?.slot.toLocaleString('en-US')}</small>
      <h2>Momentum entered. Basis filter skipped.</h2>
      <p><CoinGeckoSource /> basis range was <strong>{divergence.observed.toFixed(2)} bps</strong>. The challenger allowed {divergence.limit} bps.</p>
      <p>{divergence.net===null ? 'The entry was filled. Its exit was unscored.' : 'The control closed at '+currency(divergence.net)+' after fees. The challenger stayed flat.'}</p></article>}
    <details className="recorded-evidence" open={divergence?undefined:true} key={index}><summary>Signals, fills and order book</summary>
    <PairedDecision key={pair.windowStartAt} pair={pair} instrument={recorded.instrument} notionalUsd={recorded.notionalUsd} context={recorded.context}/></details></>
    : <>{decision && <p role="status">This timestamp is outside the recorded decision windows.</p>}
      <article className="round-summary"><small>Realized paper P&amp;L</small><RoundPlot/><div className="round-key">{recorded.variants.map(v=><span key={v.name}>{v.name} <b>{currency(v.netPnlUsd ?? 0)}</b></span>)}</div></article>
      <div className="discovery-table"><table><thead><tr><th>Window (UTC)</th><th>Momentum</th><th>Basis filter</th><th>Momentum P&amp;L</th></tr></thead>
        <tbody>{recorded.comparisons.map(w=><tr key={w.windowStartAt}><th><Link href={recordedPath(w.at!)}>{clock(w.at!)}</Link></th>
          {w.sides.map(s=><td key={s.variant.name}>{s.decision.entry?.filledSol ? 'Entered' : s.decision.conditionEvidence?.conditions.some(c=>!c.passed) ? 'Skipped' : 'Flat'}</td>)}
          <td>{w.sides[0].decision.netPnlUsd === null ? 'Unscored' : currency(w.sides[0].decision.netPnlUsd)}</td></tr>)}</tbody></table></div></>}
  </main>;
}
