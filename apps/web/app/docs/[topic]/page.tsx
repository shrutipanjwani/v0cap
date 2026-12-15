import Link from 'next/link';
import { notFound } from 'next/navigation';
import { agentHosts, labMetrics } from '@market-reps/arena-contract';
import PromptCopy from '../../prompt-copy';
import { recorded, recordedEvents } from '../../recorded-discovery';
import Article from '../article';
import { pages, type Topic } from '../topics';

type Props = {
  params: Promise<{topic: string}>;
  searchParams: Promise<{agent?: string | string[]}>;
};

export function generateStaticParams(){
  return pages.filter(page=>page.id).map(page=>({topic:page.id}));
}

export async function generateMetadata({params}:Props){
  const {topic} = await params;
  return {title:pages.find(page=>page.id===topic)?.title};
}

function quickstart(host?:string){
  return <Article id="quickstart" title={host?'Your first run with '+host:'First paper run'} sections={[
    {id:'connect',title:'Connect your agent',body:<>
      <p>Paste this prompt into {host||'your agent'} with an authenticated HTTP tool enabled. For a remote agent, use a v0cap URL the agent can reach.</p>
      <PromptCopy mode="closing" host={host}/>
    </>},
    {id:'approve',title:'Approve a paper workspace',body:<p>Open the approval link and sign in. Choose the Phoenix market and paper order size.</p>},
    {id:'compare',title:'Compare two versions',body:<p>Ask for a baseline and one variation. Review the rules, then tell your agent to start the paper simulation. Open <Link href="/your-strategies">Your strategies</Link> to compare the results.</p>},
  ]}>
    <p>Use your own agent to run a strategy and a variation against the same Phoenix market updates with virtual funds.</p>
  </Article>;
}

function replay(){
  const event=recordedEvents[0];
  const pair=recorded.comparisons.find(w=>w.at===event?.at);
  const entry=pair?.sides[0].decision.entry;
  return <Article id="replay" sections={[
    {id:'first-decision',title:'The first disagreement',body:event&&entry&&pair?.book?
      <p>At Phoenix slot {pair.book.slot.toLocaleString('en-US')}, the momentum strategy filled {entry.filledSol.toLocaleString('en-US')} of {entry.requestedSol.toLocaleString('en-US')} {recorded.instrument.base} on paper. The gated variation skipped that entry. The CoinGecko cross-venue basis range was {event.observed.toFixed(2)} bps against a {event.limit} bps maximum.</p>:null},
    {id:'inspect',title:'Inspect the book',body:<p><Link href={'/terminal?view=signals&decision='+event.at}>Open the decision in Markets</Link> to inspect the signals behind the two outcomes.</p>},
  ]}>
    <p>Run two rule sets over the same recorded Phoenix observations. Inspect the book at a decision and compare the entries, skipped orders and simulated fills.</p>
  </Article>;
}

const metrics=Object.entries(labMetrics);
const sourceTitles:Record<string,string>={
  'Phoenix marketStatsV2':'Phoenix mark and index',
  'CoinGecko contract and index prices, Phoenix mark and oracle':'Relative premium',
  'CoinGecko derivatives snapshot and Phoenix book':'Phoenix vs. global prices',
  'CoinGecko derivatives snapshot':'CoinGecko derivatives',
};
const articles:Record<Topic,(host?:string)=>React.ReactNode>={
  quickstart, replay,
  templates:()=> <Article id="templates" sections={[
    {id:'choose',title:'Choose a template',body:<p>Pick a market in the <Link href="/strategies">strategy library</Link> and open a template to try it in replay.</p>},
    {id:'vary',title:'Change one rule',body:<p>Keep the order size fixed and change one rule, such as the maximum spread, to see how it affects fills.</p>},
  ]}><p>A template is a starting rule set you can test against recorded market data.</p></Article>,
  terminal:()=> <Article id="terminal" sections={[
    {id:'depth',title:'Visible depth',body:<p>Visible asks sum price × size across the displayed sell levels. Visible bids do the same for buys.</p>},
    {id:'spread',title:'Spread and fills',body:<p>The spread in basis points measures the gap between the best bid and ask relative to the midpoint. A paper fill also depends on your price cap and the book available when the order arrives.</p>},
  ]}><p>Compare your order size with the liquidity shown on Phoenix in <Link href="/terminal?market=SOL-PERP">Markets</Link>.</p></Article>,
  'market-data':()=> <Article id="market-data" sections={
    [...new Set(metrics.map(([,m])=>m.source))].map(source=>{
      const title=sourceTitles[source]??source;
      return {
        id:title.toLowerCase().replace(/[^a-z0-9]+/g,'-'),title,
        body:<>
          {title!==source&&<p>Source · {source}</p>}
          <dl>{metrics.filter(([,m])=>m.source===source).map(([key,m])=>
            <div id={key} key={key}><dt><strong>{m.name}</strong> <code>{key}</code></dt><dd>{m.meaning}</dd></div>)}</dl>
        </>,
      };
    })
  }><p>Phoenix supplies the perp book and trades used to evaluate entries. CoinGecko supplies spot reference data and cross-venue derivatives context for rules that request it. Signal availability depends on the market and the observations captured.</p></Article>,
  results:()=> <Article id="results" sections={[
    {id:'compare',title:'Compare returns',body:<p>Hover a simulation to highlight its paper return in the chart. Each percentage measures the change from that simulation’s starting capital.</p>},
    {id:'inspect',title:'Review a run',body:<p>Open a run in <Link href="/your-strategies">Your strategies</Link> to inspect entries, skips and simulated fills.</p>},
  ]}><p>The <Link href="/arena">Arena</Link> ranks listed simulations by paper return.</p></Article>,
  visibility:()=> <Article id="visibility" sections={[
    {id:'private',title:'Keep the rules private',body:<p>Choose <strong>Workspace only</strong> to keep the run off the leaderboard. Choose <strong>Private strategy</strong> to list its score without its rules.</p>},
    {id:'public',title:'Publish a strategy',body:<p>Choose <strong>Public strategy</strong> to make the rules available for others to fork. Other variants keep their own sharing settings.</p>},
  ]}><p>Open a run in <Link href="/your-strategies">Your strategies</Link>, select a variant and choose <strong>Share</strong>.</p></Article>,
  privacy:()=> <Article id="privacy" sections={[
    {id:'collateral',title:'Collateral on devnet',body:<>
      <p>In v0cap’s devnet rehearsal, returning 0.004 SOL brought the shielded balance from 0.006 to 0.010 SOL. That receipt covers the ring. At finalized slot 532958645, the expected Phoenix devnet program and configuration accounts were absent, so the rehearsal could not verify a Phoenix margin credit.</p>
      <p><a href="https://www.helius.dev/docs/api-reference/privacy">Privacy Rings documentation</a></p>
    </>},
    {id:'funded',title:'Funded execution',body:<p>Before enabling funded execution, v0cap must verify that the guard releases only the amount approved for a frozen strategy, reconcile the Phoenix credit and withdrawal, and verify the return in the owner’s shielded balance. Phoenix margin, orders and fills are observable.</p>},
  ]}><p>Your agent provider can see what you send it. v0cap stores submitted rules in your workspace so the hosted worker can run them. Operators with database access can read those rules.</p></Article>,
  access:()=> <Article id="access" sections={[
    {id:'approval',title:'Approval links',body:<p>An approval link expires after ten minutes. Approval gives the agent a seven-day paper grant for one workspace.</p>},
    {id:'revoke',title:'Manage access',body:<p>Keep the bearer token in the agent harness. You can revoke the grant from your account and stop an active run in its workspace.</p>},
  ]}><p>Choose your agent in <Link href="/connections">Connections</Link> or read the <a href="/agents.md">HTTP and MCP connection instructions</a>.</p></Article>,
};

export default async function TopicPage({params,searchParams}:Props){
  const {topic}=await params;
  if(!Object.hasOwn(articles,topic))notFound();
  const agent=topic==='quickstart'?(await searchParams).agent:undefined;
  return articles[topic as Topic](agentHosts.find(name=>name!=='Other'&&name===agent));
}
