'use client';
import Link from 'next/link';
import {useDashboardAccount} from '../dashboard';
import ConnectionPicker from './connection-guide';
import WalletAccess from '../wallet-access';
const faqs=[
  ['How do I connect an agent?','Copy the prompt into your agent. It reads the v0cap instructions and sends an approval link for the paper workspace.'],
  ['What can the agent do?','An approved paper agent can write rules, replay them, and run variations at the approved market and size.'],
  ['Where do I see the results?','Open Your strategies for paper runs. The workspace lets you choose which scores and strategies appear in the public Arena.'],
  ['Can a paper connection spend my wallet funds?','Paper runs use simulated capital. A paper grant grants no spending authority.'],
  ['How do I disconnect?','Open Account and revoke the workspace grant. To stop an existing paper simulation, open its workspace and stop the run.'],
];
export default function Connections(){
  const {identity,failed,refresh}=useDashboardAccount();
  const agents=identity?.workspaces.filter(w=>w.agentName)??[];
  return <main className="dash-page connections-page">
    <section className="connection-setup">
      <h1>Connect your agent</h1>
      <p>Choose your agent for setup instructions and a paper experiment to try.</p>
      <ConnectionPicker/>
    </section>
    <aside className="connection-grants"><h2>Your connections</h2>
    {failed?<p>Account unavailable. <button onClick={refresh}>Retry</button></p>:!identity?<p>Loading connections…</p>:!identity.signedIn?<div className="dash-row"><p>Sign in to see your connected agents.</p><WalletAccess/></div>:agents.length?
    agents.map(w=><div key={w.id} className="dash-row"><div><strong>{w.agentName}</strong><small>{w.host} · {w.title}</small></div><span>{(w.grantExpires??0)>Date.now()?'Approved':'Inactive'}</span></div>):<p>No agents connected.</p>}</aside>
    <section className="connection-faq"><h2>FAQs</h2>{faqs.map(([q,a])=><details key={q}><summary>{q}</summary><p>{a}</p></details>)}<Link className="dash-doc-link" href="/docs#access">Agent access documentation</Link></section>
  </main>;
}
