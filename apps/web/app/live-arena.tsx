'use client';
import ReplayLink from './replay-link';
import Link from 'next/link';
import {useRouter} from 'next/navigation';
import {useState} from 'react';
import type {ArenaSimulation} from '@market-reps/arena-contract';
import EquityChart,{EquitySpark} from './equity-chart';
import {age,ageMs,capital,credit,hasFill,money,negativeEquity,net,paperReturn,percent,usd} from './arena-equity';
import {usePublicSimulations} from './use-public-simulations';
import {activeRun} from './simulation-landscape';
import ArenaSolMarket from './arena-sol-market';

export function PublicArena({initial,cohort}:{initial?:ArenaSimulation[];cohort?:string}){
  return <main className="discovery-shell arena-discover"><nav className="race-tabs" aria-label="Discovery"><Link href="/arena" aria-current="page">Arena</Link><Link href="/strategies">Strategies</Link></nav><LiveArena initial={initial} initialCohort={cohort}/></main>;
}
export default function LiveArena({initial,initialCohort}:{initial?:ArenaSimulation[];initialCohort?:string}){
  const router=useRouter();
  const {published,status}=usePublicSimulations(initial);
  const [running,setRunning]=useState(false),[market,setMarket]=useState('all'),[query,setQuery]=useState('');
  const [minAge,setAge]=useState(0),[closed,setClosed]=useState(0),[selected,select]=useState('');
  const [cohort,setCohort]=useState(initialCohort);
  const [visibility,setVisibility]=useState('all');
  const all=published.filter(r=>r.mode!=='Replay');
  const now=Math.max(0,...all.map(r=>r.observedAt??r.markAt??r.endedAt??r.startedAt??0));
  const filtered=all.filter(r=>(visibility==='all'||(visibility==='private')===Boolean(r.privateScore)) && (!running||activeRun(r)) && (!cohort||r.cohort===cohort) && (market==='all'||r.market===market) &&
    (!minAge||(ageMs(r,now)??0)>=minAge) && r.trades>=closed && [r.label,credit(r),r.agent?.trader].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const ranked=filtered.filter(r=>paperReturn(r)!=null).sort((a,b)=>paperReturn(b)!-paperReturn(a)!||a.id.localeCompare(b.id));
  const waiting=filtered.filter(r=>!hasFill(r)),unmarked=filtered.filter(r=>hasFill(r)&&paperReturn(r)==null);
  const focus=filtered.find(r=>r.id===selected)??ranked[0];
  const stats=[['Running now',all.filter(activeRun).length],['Listed simulations',all.length],['Public agents',new Set(all.filter(activeRun).flatMap(r=>r.agent?[r.agent.id]:[])).size],['Closed paper trades',all.reduce((n,r)=>n+r.trades,0)]] as const;
  const href=(id:string)=>'/arena?simulation='+encodeURIComponent(id);
  function table(rows:ArenaSimulation[]){
    return <div className="race-scroll"><table className="equity-table"><thead><tr>{['Simulation / agent','Status','Age','Return over time','Paper return','Sharpe','Max drawdown','Closed'].map(h=><th key={h}>{h}</th>)}</tr></thead>
      <tbody>{rows.map(r=><tr key={r.id} data-active={focus?.id===r.id} onMouseEnter={()=>select(r.id)} onClick={e=>{if(r.privateScore || (e.target as HTMLElement).closest('a'))return;select(r.id);if(window.matchMedia('(hover:hover)').matches)router.push(href(r.id));}}>
        <th scope="row">{r.privateScore ? <span title="Only aggregate paper performance is shared"><span aria-hidden="true" className="score-lock"/>Private strategy</span> :
          <Link href={href(r.id)} onFocus={()=>select(r.id)}>{r.label}</Link>}<small>{credit(r)}</small></th>
        <td><span className="rank-status" data-live={activeRun(r)}>{activeRun(r)?'Running':r.status}</span></td><td>{age(r,now)}</td>
        <td><EquitySpark row={r}/></td><td data-gain={(paperReturn(r)??0)>0}>{paperReturn(r)==null?'–':percent(paperReturn(r)!)}<small>{hasFill(r)&&net(r)!=null?money(net(r)!):''}</small>{negativeEquity(r)&&<small className="equity-deficit">Negative paper equity</small>}</td>
        <td>{r.sharpe==null?'–':r.sharpe.toFixed(2)}</td><td>{hasFill(r)&&r.drawdownPct!=null?percent(r.drawdownPct):'–'}</td><td>{r.trades}</td></tr>)}</tbody></table></div>;
  }
  return <><div className="race-intro"><p>Listed paper simulations on Phoenix.</p><span className="arena-feed-state" data-ready={status==='ready'}>{status==='ready'?'Connected':status==='loading'?'Connecting':'Feed disconnected'}</span></div>
    <dl className="race-totals">{stats.map(([label,n])=><div key={label}><dt>{label}</dt><dd>{status!=='ready'&&!all.length?'–':n.toLocaleString('en-US')}</dd></div>)}</dl>
    <div className="race-filters"><label><select aria-label="Market" value={market} onChange={e=>setMarket(e.target.value)}><option value="all">All markets</option>{[...new Set(all.map(r=>r.market).filter(Boolean))].sort().map(m=><option key={m}>{m}</option>)}</select></label>
      <label><select aria-label="Strategy" value={visibility} onChange={e=>setVisibility(e.target.value)}><option value="all">Public and private</option><option value="public">Public strategies</option><option value="private">Private strategies</option></select></label>
      <label><select aria-label="Status" value={running?'running':'all'} onChange={e=>setRunning(e.target.value==='running')}><option value="all">Running and finished</option><option value="running">Running only</option></select></label>
      <label><select aria-label="Age" value={minAge} onChange={e=>setAge(+e.target.value)}><option value={0}>Any age</option><option value={3600000}>1h or older</option><option value={86400000}>1d or older</option><option value={604800000}>7d or older</option></select></label>
      <label><select aria-label="Closed trades" value={closed} onChange={e=>setClosed(+e.target.value)}>{[0,1,5,20].map(n=><option key={n} value={n}>{n?n+'+ closed':'Any trades'}</option>)}</select></label>
      {cohort && <button onClick={()=>{setCohort(undefined);window.history.replaceState(null,'','/arena');}}>Show all cohorts</button>}
      <input type="search" aria-label="Search simulations" placeholder="Strategy, publisher or agent" value={query} onChange={e=>setQuery(e.target.value)}/></div>
    {ranked.some(r=>!r.privateScore) && <EquityChart rows={ranked.filter(r=>!r.privateScore)} focus={focus?.privateScore?undefined:focus} select={select}/>}
    {focus && !focus.privateScore && <div className="race-focus score-focus"><span><b>{focus.label}</b><small>{credit(focus)}</small></span><span><small>Starting capital</small>{capital(focus)?usd.format(capital(focus)!):'–'}</span><span><small>Paper return</small>{paperReturn(focus)!=null?percent(paperReturn(focus)!):'–'}</span><Link href={href(focus.id)}>View simulation</Link>{focus.fork && <ReplayLink href={'/strategies?fork='+focus.id}>Fork strategy</ReplayLink>}</div>}
    <section className="race-rank"><header><h2>Leaderboard</h2><p>Paper return since start</p></header>{ranked.length?table(ranked):<p className="score-empty">{filtered.length?'No ranked simulations in this selection.':'No simulations match these filters.'}</p>}
      {[['Awaiting first fill',waiting],['Awaiting verified equity',unmarked]].map(([title,list])=>(list as ArenaSimulation[]).length>0 && <details key={String(title)}><summary>{String(title)} · {(list as ArenaSimulation[]).length}</summary>{table(list as ArenaSimulation[])}</details>)}</section>
    {(market==='all'||market==='SOL-PERP')&&<ArenaSolMarket/>}</>;
}
