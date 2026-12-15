'use client';
import ReplayLink from './replay-link';
import {useMemo,useState} from 'react';
import {describeLabRule,type ArenaTemplate,type CatalogScore,type OfficialStrategy} from '@market-reps/arena-contract';
import {usePublicList} from './use-public-list';
import {usePublicSimulations} from './use-public-simulations';
import {btcReplayId,btcReplayPresets,btcReplaySummary} from './btc-replay-presets';

type Entry={id:string;label:string;market:string;source:string;family:string;href:string;score?:Pick<CatalogScore,'netUsd'|'closed'|'unscored'>;recorded?:ReturnType<typeof btcReplaySummary>;evidence?:string;publisher?:string;description?:string;holdout?:CatalogScore['holdout']};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const positive=(s?:Entry['score'])=>!!s && s.closed>0 && !s.unscored && (s.netUsd??0)>0;
function dispersion(t:ArenaTemplate,source:string):Entry {
  const limits=[t.limitBps,t.limitBps<=9997?t.limitBps+3:t.limitBps-3].join(',');
  return {id:t.id,label:t.label,market:t.market,source,family:'Dispersion breakout',href:'/arena?replay=dispersion&selection=0&limits='+encodeURIComponent(limits)};
}
function formatScore(score?:Entry['score']) {
  if (!score || score.netUsd===null) return 'Unscored';
  return score.closed ? usd.format(score.netUsd) : 'No closes';
}
export default function StrategyCatalog() {
  const catalog=usePublicList<OfficialStrategy & {score:CatalogScore}>('/api/arena/catalog');
  const community=usePublicList<ArenaTemplate>('/api/arena/templates');
  const {published}=usePublicSimulations();
  const [query,setQuery]=useState(''),[source,setSource]=useState('All publishers'),[market,setMarket]=useState('All markets'),[wins,setWins]=useState(false),[page,setPage]=useState(0);
  const items=useMemo<Entry[]>(()=>[
    ...catalog.items.map(s=>({id:s.id,label:s.name,market:s.market,source:'v0cap',family:s.family,score:s.score,holdout:s.score.holdout,description:describeLabRule(s.draft),evidence:'Recorded',href:'/strategies?replay='+s.id})),
    dispersion({id:'sol-dispersion',label:'15-minute breakout · Dispersion limit',market:'SOL-PERP',limitBps:12},'v0cap'),
    ...btcReplayPresets.map<Entry>(s=>({id:btcReplayId(s),label:s.name,market:'BTC-PERP',source:'v0cap',family:s.family,
      description:s.description,recorded:btcReplaySummary(s),href:'/strategies?replay='+btcReplayId(s)})),
    ...published.filter(r=>r.fork).map<Entry>(r=>({id:r.id,label:r.label,market:r.market,source:'Community',
      family:r.fork!.kind==='btc'?'BTC execution':'Agent strategy',publisher:r.agent?.trader,href:'/strategies?fork='+r.id,
      evidence:'Forward paper',score:{netUsd:r.pnl,closed:r.trades,unscored:r.pnl===null?1:0}})),
    ...community.items.filter(t=>!published.some(r=>r.id===t.id && r.fork)).map(t=>{
      const run=published.find(r=>r.id===t.id);
      return {...dispersion(t,'Community'),publisher:run?.agent?.trader,
        ...(run && {evidence:run.mode==='Replay'?'Recorded':'Forward paper',score:{netUsd:run.pnl,closed:run.trades,unscored:run.pnl===null?1:0}})};
    })
  ].sort((a,b)=>Number(positive(b.holdout??b.score))-Number(positive(a.holdout??a.score)) || Number(!!b.score?.closed)-Number(!!a.score?.closed) || a.label.localeCompare(b.label)),[catalog.items,community.items,published]);
  const filtered=items.filter(s=>(source==='All publishers'||s.source===source) && (market==='All markets'||s.market===market) && (!wins||positive(s.holdout??s.score)) && [s.label,s.market,s.source,s.family,s.publisher,s.description].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const pages=Math.max(1,Math.ceil(filtered.length/15)),current=Math.min(page,pages-1);
  return <><header className="catalog-head"><h1>Strategy library</h1><p>{items.length} strategies · {new Set(items.map(s=>s.market)).size} Phoenix markets</p></header>
    <div className="race-filters"><input type="search" aria-label="Search templates" placeholder="Find a strategy or signal" value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}}/>
    <select aria-label="Publisher" value={source} onChange={e=>{setSource(e.target.value);setPage(0);}}>{['All publishers','v0cap','Community'].map(o=><option key={o}>{o}</option>)}</select>
    <select aria-label="Market" value={market} onChange={e=>{setMarket(e.target.value);setPage(0);}}>{['All markets',...Array.from(new Set(items.map(s=>s.market))).sort()].map(o=><option key={o}>{o}</option>)}</select>
    <button aria-pressed={wins} onClick={()=>{setWins(!wins);setPage(0);}}>Positive closed P&L</button></div>
    {(catalog.failed||community.failed) && <p role="status">Some templates could not be loaded.</p>}
    <section className="catalog-list"><header><span>Strategy / publisher</span><span>Latest paper result</span><span>Activity</span><span/></header>
    {filtered.slice(current*15,(current+1)*15).map(s=><article key={s.id}><div><ReplayLink href={s.href}>{s.label}</ReplayLink><small>{s.market} · {s.family} · {s.publisher??s.source}</small>{s.description && <small className='catalog-rule'>{s.description}</small>}</div>
      <div data-gain={positive(s.holdout??s.score)}>{s.recorded?.value??formatScore(s.holdout??s.score)}<small>{s.recorded?.metric??(s.holdout?'Holdout P&L':s.evidence && s.evidence+' P&L')}{s.score && s.score.unscored>0 && s.evidence==='Recorded'?' · Partial':''}</small></div><div>{s.recorded?.activity??(s.score ? (s.holdout??s.score).closed+' closed' : '–')}</div><ReplayLink className="replay-link" href={s.href}>{s.href.startsWith('/strategies?fork=')?'Fork strategy':'Try in replay'}</ReplayLink></article>)}
    {!filtered.length && <p>{wins?'No strategies with positive closed P&L match these filters.':'No strategies match these filters.'}</p>}</section>
    {pages>1 && <div className="catalog-pages"><small>{filtered.length} results · Page {current+1} of {pages}</small><button disabled={!current} onClick={()=>setPage(current-1)}>Previous</button><button disabled={current===pages-1} onClick={()=>setPage(current+1)}>Next</button></div>}
    </>;
}
