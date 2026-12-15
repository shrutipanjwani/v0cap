'use client';

import {useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import {agentHosts} from '@market-reps/arena-contract';
import PromptCopy from '../prompt-copy';
import './connections.css';

type Host = (typeof agentHosts)[number];
type Setup = {
  mark:string;
  logo?:string;
  instruction:string;
  remote?:boolean;
};

const setups: Record<Host,Setup> = {
  Codex: {mark:'CX',logo:'codex.svg',instruction:'Open a Codex thread with network access to this v0cap instance. Paste the experiment below into the thread.'},
  Claude: {mark:'CL',logo:'claude.svg',instruction:'In Claude Code, paste the experiment in a session with network access. In Claude chat, use a configured tool that can make authenticated HTTP requests.'},
  ChatGPT: {mark:'GP',logo:'openai.svg',remote:true,instruction:'Open a GPT with a configured HTTP action or tool that can create a v0cap connection and keep its bearer token on the tool server. Send the experiment to that GPT.'},
  Grok: {mark:'GK',logo:'grok.svg',remote:true,instruction:'Use a Grok agent whose tool runner can send HTTP requests and store secrets. Give the runner access to v0cap, then send the experiment to the agent.'},
  Muse: {mark:'Mu',logo:'muse.png',remote:true,instruction:'Choose a Muse workspace with an HTTP tool that can reach v0cap and store a bearer token. Give that workspace the experiment below.'},
  Hermes: {mark:'He',logo:'hermes.png',instruction:'Open your Hermes agent with a shell or an HTTP tool that can reach v0cap. Send the experiment and let the runtime retain the connection token.'},
  Other: {mark:'{}',instruction:'Create a paper connection from your client using the request below. Store the returned token in your client and open approvalPath in your browser.'},
};

const limits = [12,5,8,10,15,20];
const example = 'Buy SOL when it breaks its prior 15-minute high. Use a 12 bps cross-venue dispersion limit. Compare 5, 8, 10, 15 and 20 bps on the same clock with $1,000 paper per strategy.';
const nameOf = (host:Host)=>host==='Other'?'Custom client':host;

function Mark({host}:{host:Host}) {
  const {logo,mark}=setups[host];
  return <span className="client-mark" data-host={host} aria-hidden="true">
    {logo?<img alt="" src={'/agents/'+logo} width="22" height="22"/>:mark}
  </span>;
}

function RequestDetails({host,origin}:{host:Host;origin:string}) {
  const request=JSON.stringify({name:nameOf(host),host,experiment:{market:'SOL-PERP',notionalUsd:1000,limitsBps:limits}},null,2);
  return <details className="request-details" open={host==='Other'||undefined}>
    <summary>HTTP setup for your tool runner</summary>
    <p>Send JSON to this endpoint. Return the approval link to the trader and keep the token in the runner’s secret store.</p>
    <code>POST {origin}/api/agent-connections</code>
    <pre tabIndex={0}>{request}</pre>
    <p>Poll the status endpoint with the bearer token. After approval, use the returned <code>mcp</code> or <code>workspace</code> path with the same authorization header.</p>
    <code>GET /api/agent-connections/&#123;id&#125;/status</code>
    <Link href="/agents.md" target="_blank" rel="noreferrer">Full agent instructions ↗</Link>
  </details>;
}

function Guide({host,close}:{host:Host;close:()=>void}) {
  const client=setups[host];
  const dialog=useRef<HTMLDialogElement>(null);
  const [origin,setOrigin]=useState('');
  useEffect(()=>{
    setOrigin(window.location.origin);
    const panel=dialog.current!;
    panel.showModal();
    return ()=>{panel.close();};
  },[]);
  const localHost=/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(origin);
  return <dialog ref={dialog} className="client-guide" aria-labelledby="connection-guide-title"
    onCancel={e=>{e.preventDefault();close();}} onClick={e=>{
      if(e.target===dialog.current && e.clientX<dialog.current!.getBoundingClientRect().left)close();
    }}>
    <header className="guide-top"><Mark host={host}/><div><small>Connection guide</small><h2 id="connection-guide-title">Connect {nameOf(host)}</h2></div>
      <button type="button" autoFocus aria-label="Close connection guide" onClick={close}>×</button>
    </header>
    <ol className="connection-steps">
      <li><h3>{host==='Other'?'Request a paper connection':'Send your experiment'}</h3><p>{client.instruction}</p>
        {client.remote && localHost && <p className="local-tool-note">This preview uses localhost. A hosted tool runner needs a reachable v0cap HTTPS deployment. Open Connections there for its setup prompt.</p>}
        {host!=='Other' && <div className="guide-prompt"><PromptCopy mode="closing" host={host} idea={example}/></div>}
        <RequestDetails host={host} origin={origin}/>
      </li>
      <li><h3>Review the paper workspace</h3><p>On first use, open the approval link and sign in. Check the market, paper size and dispersion limits before choosing <strong>Approve paper workspace</strong>.</p>
        <div className="grant-preview"><div><span>Example approval</span><b>Private paper run</b></div>
          <dl><div><dt>Market</dt><dd>Phoenix SOL-PERP</dd></div><div><dt>Per strategy</dt><dd>$1,000 paper</dd></div>
          <div><dt>Original</dt><dd>12 bps</dd></div><div><dt>Variations</dt><dd>5 · 8 · 10 · 15 · 20 bps</dd></div></dl>
        </div>
      </li>
      <li><h3>Open the six simulations</h3><p>Approval starts the original and five variations on the same market update. Follow the Arena link returned by your agent, or open the run in Your strategies.</p>
        <Link className="guide-destination" href="/your-strategies" onClick={close}>Your strategies</Link>
      </li>
    </ol>
  </dialog>;
}

export default function ConnectionPicker() {
  const [selected,select]=useState<Host|null>(null);
  const trigger=useRef<HTMLButtonElement|null>(null);
  function close(){select(null);requestAnimationFrame(()=>trigger.current?.focus());}
  return <><div className="client-grid" aria-label="Choose your agent">{(['Codex',...agentHosts.filter(h=>h!=='Codex')] as Host[]).map(host=>
    <button key={host} className="client-tile" type="button" aria-haspopup="dialog" onClick={e=>{trigger.current=e.currentTarget;select(host);}}>
      <Mark host={host}/><span className="client-title">{nameOf(host)}</span>
    </button>
  )}</div>{selected && <Guide host={selected} close={close}/>}</>;
}
