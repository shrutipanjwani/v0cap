'use client';
import {useEffect,useState} from 'react';
import Link from 'next/link';
import {btcSettings,describeLabRule} from '@market-reps/arena-contract';
import {requestArena} from './arena-api';
import {useDashboardAccount} from './dashboard';
import WalletAccess from './wallet-access';
import WorkspaceChart from './workspace-chart';
import WorkspacePanel,{type Context,type Panel} from './workspace-actions';
import {cash,inspectUrl,runUrl,session,signed,stamp,tone,type Workspace} from './workspace-data';
import './strategy-workspace.css';

type Props={workspace:string;runId?:string;selection?:string};
function Positions({ctx}:{ctx:Context}){
  const {run,index,workspace}=ctx;
  const v=run.variants[index];
  const [choice,change]=useState<string>();
  const tab=choice??(v.position||!v.closed?'Open':'Closed');
  const active=run.positions.find(t=>!t.exit);
  const closed=run.positions.filter(t=>t.exit);
  const inspect=(seq?:number)=>inspectUrl(workspace,run.id,index,seq);
  const asset=run.market.split('-')[0];
  return <section className="ws-positions">
    <div className="ws-tabs">{['Open','Closed','Fills'].map((t,i)=><button key={t} aria-pressed={tab===t} onClick={()=>change(t)}>{t} <small>{[Number(Boolean(v.position)),v.closed,v.fills][i]}</small></button>)}</div>
    {tab==='Open'&&(v.position?<article>
      <div className="ws-flex"><strong>{run.market} · {v.position>0?'Long':'Short'}</strong><span>{Math.abs(v.position)} {asset}</span></div>
      <div className="ws-flex"><span>Entry {cash(active?.entryPrice)}</span><span>Mark {cash(v.mark)}</span></div>
      {active&&<Link href={inspect(active.entry)}>Entry · {stamp(active.opened)}</Link>}
    </article>:<p>No open position</p>)}
    {tab==='Closed'&&<>{closed.map(t=><article key={t.exit+':'+t.entry}>
      <div className="ws-flex"><strong>{run.market} · {t.side}</strong><strong className={tone(t.netUsd)}>{signed(t.netUsd)}</strong></div>
      <div className="ws-flex"><span>{t.quantity} {asset} at {cash(t.entryPrice)}</span><span>{cash(t.feesUsd)} fees</span></div>
      <div className="ws-flex"><Link href={inspect(t.entry)}>Entry · {stamp(t.opened)}</Link><Link href={inspect(t.exit)}>Exit · {stamp(t.closed!)}</Link></div>
    </article>)}
    <small>{closed.length?'After fees · Funding shown separately':v.closed?'No complete trade in recent fills.':'No closed positions'}</small>
    {v.closed>closed.length&&<small>Showing {closed.length} of {v.closed} closed positions</small>}</>}
    {tab==='Fills'&&(v.fills?<>{run.events.filter(e=>e.kind!=='Funding').reverse().map((e,i)=><Link className="ws-fill" key={i} href={inspect(e.sequence)}>
      <span>{e.kind}<small>{stamp(e.at)}</small></span><span>{cash(e.turnoverUsd)}<small>{cash(e.feeUsd)} fee</small></span></Link>)}<small>Recent fills · Select a fill to inspect its packet</small></>:<p>No fills yet</p>)}
  </section>;
}

function Desk({ctx,runs,refresh,choose}:{ctx:Context;runs:Workspace['runs'];refresh:()=>void;choose:(i:number)=>void}){
  const {workspace,index,run,title,agent}=ctx;
  const [panel,open]=useState<Panel>();
  const v=run.variants[index];
  const inspect=(seq?:number)=>inspectUrl(workspace,run.id,index,seq);
  const live=run.status==='running';
  const net=v.netUsd;
  const variation=run.btc||v.draft&&(!v.draft.lookbackMs||v.draft.conditions?.length);
  const canCopy=!!(run.btc||v.draft);
  const twap=run.btc?.preset==='twap';
  const metric=(i:number)=>twap?run.variants[i].shortfallUsd:run.variants[i].netUsd;
  const closedNet=v.closedNetUsd;
  const amount=net==null?null:run.capital+net;
  const running=net==null||closedNet==null?null:net-closedNet;
  return <>
    <header className="ws-toolbar"><div>
      <h1>{title}</h1><div className="ws-sub"><span data-live={live}>{run.status}</span><span>{run.market}</span><span>Paper · Phoenix</span>
      {runs.length>1?<select aria-label="Switch paper run" value={run.id} onChange={e=>location.assign(runUrl(workspace,e.target.value))}>
        {runs.map(r=><option value={r.id} key={r.id}>{stamp(r.startedAt)} · {r.count} {r.count===1?'strategy':'strategies'} · {r.status}</option>)}</select>:<span>{stamp(run.startedAt)}</span>}</div>
    </div><div className="ws-actions">
      {!!variation&&<button className="ws-primary" onClick={()=>open('Run variations')}>Run variations</button>}
      {canCopy&&<button onClick={()=>open('Fork')}>Fork</button>}
      <button onClick={()=>open('Share')}>Share</button>
      <button onClick={()=>open('Code')}>Code</button>
    </div></header>
    {run.error&&<p role="alert">{run.error}</p>}
    {run.missingFunding>0&&<p role="status">P&amp;L pending · {run.missingFunding} missing funding updates</p>}
    <div className="ws-grid">
      <div className="ws-col">
        <section className="ws-performance ws-box">
          <div className="ws-account">
            <div className="ws-flex"><span>Paper account value</span><select aria-label="Selected strategy" value={index} onChange={e=>choose(Number(e.target.value))}>
              {run.variants.map((r,i)=><option value={i} key={r.id}>{r.name}</option>)}</select></div>
            <div className="ws-amount">{amount==null?'Pending':cash(amount)}</div>
            <div className="ws-metrics">
              <span>Net P&amp;L<strong className={tone(net)}>{signed(net)}</strong></span>
              <span>Open P&amp;L<strong className={tone(running)}>{signed(running)}</strong></span>
              <span>Realized incl. funding<strong className={tone(closedNet)}>{signed(closedNet)}</strong></span>
            </div>
          </div>
          <WorkspaceChart index={index} run={run} inspect={inspect}/>
        </section>
        <section className="ws-box ws-variants">
          <div className="ws-flex"><h2>{run.variants.length>1?'Variations':'Strategy'}</h2><small>{cash(run.capital)} paper each</small></div>
          <div className="ws-scroll"><table><thead><tr><th>{run.btc?btcSettings[run.btc.preset].parameter:'Strategy'}</th><th>{twap?'Shortfall':'Net P&L'}</th>{run.variants.length>1&&<th>{twap?'Saved':'vs. original'}</th>}<th>Closed</th><th>Fees</th></tr></thead>
            <tbody>{run.variants.map((r,i)=>{
              const current=metric(i),base=metric(0);
              const diff=i===0||current==null||base==null||(!twap&&r.controlId!==run.variants[0].id)?null:twap?base-current:current-base;
              return <tr key={r.id} aria-selected={index===i} onClick={()=>choose(i)}>
                <th scope="row"><button type="button" aria-pressed={index===i}>{run.btc?run.btc.values[i]:r.name}</button></th>
                <td className={twap?'':tone(current)}>{twap?cash(current):signed(current)}</td>{run.variants.length>1&&<td className={tone(diff)}>{signed(diff)}</td>}
                <td>{r.closed}</td><td>{cash(r.feesUsd)}</td>
              </tr>;
            })}</tbody></table></div>
        </section>
      </div>
      <div className="ws-col">
        <section className="ws-box"><div className="ws-flex"><h2>Positions</h2><small>{v.name}</small></div><Positions key={v.id} ctx={ctx}/></section>
        <section className="ws-box ws-info">
          <div className="ws-flex"><h2>Strategy</h2><button onClick={()=>open('Code')}>View code</button></div>
          <strong>{v.name}</strong>
          {v.draft&&<p>{describeLabRule(v.draft)}</p>}
          <dl>{[['Max drawdown',v.drawdownPct==null?'–':v.drawdownPct.toFixed(2)+'%'],['Sharpe',v.sharpe?.toFixed(2)??'–'],['Fees',cash(v.feesUsd)],['Funding',signed(v.fundingUsd)]].map(([key,value])=><div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
          <div className="ws-decision"><small>Latest decision</small><p>{v.lastDecision||'Waiting for a decision'}</p>
            <div className="ws-flex"><Link href={inspect()}>Inspect signals</Link>{run.firstDifference&&<Link href={inspect(run.firstDifference)}>First difference</Link>}</div>
          </div>
          <div className="ws-flex"><span>{agent||'No connected agent'}</span><button onClick={()=>open('Agent')}>{agent?'Ask my agent':'Connect agent'}</button></div>
        </section>
        <div className="ws-flex ws-tools"><Link href="/your-strategies">All paper runs</Link>
          {live&&<button onClick={()=>open('Stop run')}>Stop run</button>}</div>
      </div>
    </div>
    {panel&&<WorkspacePanel key={v.id+panel} ctx={ctx} panel={panel} close={()=>open(undefined)} refresh={()=>{open(undefined);refresh()}}/>}
  </>;
}

export default function StrategyWorkspace({workspace,runId,selection}:Props){
  const {identity}=useDashboardAccount();
  const member=identity?.workspaces.find(w=>w.id===workspace);
  const agent=member?.grantExpires&&member.grantExpires>Date.now()&&member.agentName?[member.agentName,member.host].filter(Boolean).join(' · '):undefined;
  const [index,select]=useState(Number(selection??0));
  const [pinned,pin]=useState(runId);
  useEffect(()=>select(Number(selection??0)),[selection]);
  const [data,set]=useState<{workspace:Workspace;index:number}>();
  const [error,fail]=useState(''),[denied,deny]=useState(false),[revision,update]=useState(0);
  const refresh=()=>update(r=>r+1);
  useEffect(()=>{
    const c=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    let run=pinned;
    async function read(){
      try{
        const query=new URLSearchParams({selection:String(index)});
        if(run)query.set('run',run);
        const result=await requestArena<Workspace>('/api/theses/'+encodeURIComponent(workspace)+'/workspace?'+query,{signal:c.signal,headers:session});
        if(c.signal.aborted)return;
        if(!result.run){
          location.replace('/terminal?'+new URLSearchParams({view:'workspace',accountThesis:workspace,market:result.market}));return;
        }
        if(!run){
          run=result.run.id;pin(run);
          window.history.replaceState(window.history.state,'',runUrl(workspace,run,index));
        }
        set({workspace:result,index});fail('');deny(false);
      }catch(e){
        if(c.signal.aborted)return;
        if([401,403].includes((e as {status:number}).status)){set(undefined);deny(true);return}
        fail(e instanceof Error?e.message:'Could not refresh this workspace.');
      }
      if(!c.signal.aborted)timer=setTimeout(read,5000);
    }
    void read();
    const reset=()=>{c.abort();set(undefined);deny(false);refresh()};
    window.addEventListener('v0cap-identity',reset);
    return ()=>{clearTimeout(timer);c.abort();window.removeEventListener('v0cap-identity',reset)};
  },[workspace,pinned,index,revision]);
  const run=data?.workspace.run;
  function choose(i:number){
    if(!run)return;
    window.history.replaceState(window.history.state,'',runUrl(workspace,run.id,i));
    select(i);
  }
  return <main className="ws-page">
    {error&&<p role="alert">{error} <button onClick={refresh}>Retry</button></p>}
    {denied?<section><h1>Private workspace</h1><p>Sign in with the account that owns this strategy.</p><WalletAccess/></section>:
      run?.variants.length&&data?<div aria-busy={data.index!==index}><Desk key={run.id} ctx={{workspace,run,index:data.index,title:data.workspace.title,agent}} runs={data.workspace.runs} choose={choose} refresh={refresh}/></div>:
      !error&&<p role="status">{run?'Waiting for the first market update…':'Loading workspace…'}</p>}
  </main>;
}
