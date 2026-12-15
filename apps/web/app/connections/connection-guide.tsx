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
  Codex: {mark:'CX',logo:'codex.svg',instruction:'Paste the prompt into a Codex thread with network access to v0cap.'},
  Claude: {mark:'CL',logo:'claude.svg',instruction:'Paste the prompt into Claude Code with network access. In Claude chat, use a tool that can make authenticated HTTP requests.'},
  ChatGPT: {mark:'GP',logo:'openai.svg',remote:true,instruction:'Send the prompt to a GPT with an HTTP action that can connect to v0cap and store the token on the tool server.'},
  Grok: {mark:'GK',logo:'grok.svg',remote:true,instruction:'Paste the prompt into a Grok session with a tool that can send HTTP requests and store secrets.'},
  Muse: {mark:'Mu',logo:'muse.png',remote:true,instruction:'Paste the prompt into a Muse workspace with an HTTP tool that can reach v0cap and store a bearer token.'},
  Hermes: {mark:'He',logo:'hermes.png',instruction:'Send the prompt to your Hermes agent with a shell or an HTTP tool that can reach v0cap and store the token.'},
  Other: {mark:'{}',instruction:'Create a paper connection from your client using the request below. Store the returned token in your client and open approvalPath in your browser.'},
};

const nameOf = (host:Host)=>host==='Other'?'Custom client':host;

function Mark({host}:{host:Host}) {
  const {logo,mark}=setups[host];
  return <span className="client-mark" data-host={host} aria-hidden="true">
    {logo?<img alt="" src={'/agents/'+logo} width="22" height="22"/>:mark}
  </span>;
}

function RequestDetails({host,origin}:{host:Host;origin:string}) {
  const request=JSON.stringify({name:nameOf(host),host},null,2);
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
      <li><h3>{host==='Other'?'Request a paper connection':'Send the connection prompt'}</h3><p>{client.instruction}</p>
        {client.remote && localHost && <p className="local-tool-note">This preview uses localhost. A hosted tool runner needs a reachable v0cap HTTPS deployment. Open Connections there for its setup prompt.</p>}
        {host!=='Other' && <div className="guide-prompt"><PromptCopy mode="closing" host={host}/></div>}
        <RequestDetails host={host} origin={origin}/>
      </li>
      <li><h3>Choose your workspace</h3><p>Open the approval link and sign in. Select an existing workspace or choose a market and paper size. Then select <strong>Approve paper agent</strong>.</p>
        <div className="grant-preview"><div><span>Agent access</span><b>Paper only</b></div>
          <dl><div><dt>Access lasts</dt><dd>7 days</dd></div><div><dt>Workspace</dt><dd>Private</dd></div>
          <div><dt>Wallet spending</dt><dd>None</dd></div></dl>
        </div>
      </li>
      <li><h3>Describe your idea</h3><p>Tell your agent what you want to test. Review the rules and ask it to replay them or start a paper run. Follow the private Arena link to see the results.</p>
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
