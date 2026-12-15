'use client';
import ReplayLink from './replay-link';
import Link from 'next/link';
import {useState} from 'react';
import type {ArenaDecision,ArenaSimulation,ArenaTemplate} from '@market-reps/arena-contract';
import {capital,clock,eventUrl,money,negativeEquity,net,paperReturn,percent,usd} from './arena-equity';
import {usePublicList} from './use-public-list';
import EquityChart from './equity-chart';

export default function RunEquityDetail({run,rows}:{run:ArenaSimulation;rows:ArenaSimulation[]}){
  const [selected,select]=useState(run.id);
  const focus=rows.find(r=>r.id===selected)??run;
  const {items:templates}=usePublicList<ArenaTemplate>('/api/arena/templates');
  const template=templates.find(t=>t.id===focus.id);
  const {items:decisions}=usePublicList<ArenaDecision>('/api/arena/decisions?simulation='+focus.id);
  const size=capital(focus),value=net(focus),rate=paperReturn(focus);
  const original=rows.find(r=>r.id===focus.experiment?.controlId);
  const markedPosition=focus.positionValueUsd;
  const fields=[
    ['Starting capital',size?usd.format(size):'–'],
    ['Cash from buys and sells',focus.tradeCashUsd!=null?money(focus.tradeCashUsd):'–'],
    ['Position at mark',markedPosition!=null?money(markedPosition):'–'],
    ['Trading fees',focus.feesUsd!=null?money(-focus.feesUsd):'–'],
    ['Settled funding',focus.fundingUsd!=null?money(focus.fundingUsd):'–'],
    ['Paper equity',size && value!=null?usd.format(size+value):'–'],
  ];
  return <div className="run-equity"><EquityChart rows={rows} select={select} focus={focus} decisions={decisions}/>
    <header className="run-equity-head"><div><h2>{focus.label}</h2><small>{focus.agent?.name} · {focus.market} · {focus.position==null?focus.status:focus.position===0?'Flat':focus.position>0?'Long':'Short'}</small></div>
      <strong>{rate===null?'Awaiting score':percent(rate)}<small>{value==null?'Mark unavailable':money(value)}</small></strong>
      {template && <ReplayLink href={'/arena?replay=dispersion&selection=0&limits='+[template.limitBps,template.limitBps<=9997?template.limitBps+3:template.limitBps-3].join(',')}>Try in replay</ReplayLink>}</header>
    {negativeEquity(focus)&&<p className="equity-deficit">Losses exceed starting capital. This paper strategy uses a fixed order size and can continue with negative equity.</p>}
    <dl className="equity-ledger">{fields.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
    <p>{focus.trades} closed · {focus.drawdownPct!=null?percent(focus.drawdownPct):'–'} max drawdown{focus.sharpe!=null?' · '+focus.sharpe.toFixed(2)+' annualized hourly Sharpe':''}</p>
    {original&&focus.pnl!=null&&original.pnl!=null&&<p>Closed P&amp;L {money(focus.pnl)} · Original {money(original.pnl)}{original.feesUsd!=null&&focus.feesUsd!=null?' · '+money(original.feesUsd-focus.feesUsd)+' fees saved':''}</p>}
    {Boolean(focus.events?.length) && <details><summary>Recorded fills and funding</summary>{focus.events!.slice().reverse().map((e,i)=><Link key={e.sequence+'-'+i} href={eventUrl(focus.id,e.sequence)}>{clock(e.at)} · {e.kind} · {e.turnoverUsd!=null?usd.format(e.turnoverUsd)+' filled':money(e.paymentUsd??0)}</Link>)}</details>}
  </div>;
}
