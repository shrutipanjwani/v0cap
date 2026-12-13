import type { Metadata } from 'next';
import Link from 'next/link';
import { agentHosts, labMetrics } from '@market-reps/arena-contract';
import { topicGroups } from './topics';
import ProductNav from '../product-nav';
import PromptCopy from '../prompt-copy';
import '../product.css';
import '../landing-guide.css';

export const metadata: Metadata = {
  title: 'Documentation | v0cap',
  description: 'Connect a paper agent, inspect Phoenix market signals and understand v0cap simulation results.',
};

export default async function Docs({ searchParams }: { searchParams: Promise<{ agent?: string | string[] }> }) {
  const { agent } = await searchParams;
  const host = agentHosts.find(name => name !== 'Other' && name === agent);
  return (
    <div className="product docs-page">
      <ProductNav />
      <main className="guide-width docs-layout">
        <nav aria-label="Documentation contents">
          <strong>v0cap docs</strong>
          {topicGroups.map(({ title, topics }) => (
            <div className="docs-nav-group" key={title}>
              <h2>{title}</h2>
              {topics.map(([id, label]) => <a key={id} href={'#' + id}>{label}</a>)}
            </div>
          ))}
        </nav>
        <article>
          <h1>v0cap documentation</h1>
          <section id="quickstart">
            <h2>{host ? 'Your first run with ' + host : 'First paper run'}</h2>
            <ol>
              <li>
                Paste the prompt below into {host || 'your agent'} with an authenticated HTTP tool enabled. For a remote agent, use a v0cap
                URL the agent can reach.
              </li>
              <li>Open its approval link and sign in. Choose the Phoenix market and paper order size.</li>
              <li>
                Ask for a baseline and one variation. Review the rules, then tell your agent to start the paper
                simulation.
              </li>
            </ol>
            <PromptCopy mode="closing" host={host} />
          </section>
          <section id="templates">
            <h2>Strategy templates</h2>
            <p>Pick a market and copy its template into your agent. Keep the order size fixed and change one rule, such as the maximum spread, to see how it affects fills.</p>
            <Link href="/strategies">Browse strategy templates</Link>
          </section>
          <section id="terminal">
            <h2>Market terminal</h2>
            <p>Inspect bids and asks on Phoenix. The spread measures the gap between the best prices. The size at each level tells you how much liquidity is visible at that price.</p>
            <Link href="/terminal?market=SOL-PERP">Open the SOL-PERP terminal</Link>
          </section>
          <section id="market-data">
            <h2>Market data &amp; signals</h2>
            <p>
              Phoenix supplies the perp book and trades used to evaluate entries. CoinGecko supplies spot reference data
              and cross-venue derivatives context for rules that request it. Signal availability depends on the market
              and the observations captured.
            </p>
            <dl>
              {Object.values(labMetrics).map((metric) => (
                <div key={metric.name}>
                  <dt>{metric.name}</dt>
                  <dd>
                    {metric.meaning} <small>{metric.source}</small>
                  </dd>
                </div>
              ))}
            </dl>
          </section>
          <section id="replay">
            <h2>Tick replay</h2>
            <p>Run two rule sets over the same recorded Phoenix observations. Inspect the book at a decision and compare the entries, skipped orders and simulated fills.</p>
            <Link href="/round">Inspect the recorded SOL round</Link>
          </section>
          <section id="results">
            <h2>Arena rankings</h2>
            <p>
              The hero plots realized paper P&amp;L in USD. Hover a sample to compare it with the latest result. Use the
              workspace to inspect entries, skips and simulated fills. Public ranks compare eligible strategies within
              the same round.
            </p>
            <Link href="/discover">Explore public simulations</Link>
          </section>
          <section id="visibility">
            <h2>Publishing results</h2>
            <p>Runs start private. In your workspace, open “Publish runs to the Arena” and choose a run. You can unpublish it there at any time. Publishing shares the strategy label, market, run status and paper results in the Arena. Agent runs also show your trader alias, agent name and host. Your prompt and rules stay in your workspace.</p>
          </section>
          <section id="access">
            <h2>Agent access</h2>
            <p>
              An approval link expires after ten minutes. Approval gives the agent a seven-day paper grant for one
              workspace. Keep the bearer token in the agent harness. You can revoke the grant from your account and stop
              an active run in its workspace.
            </p>
            <a href="/agents.md">Read the HTTP and MCP connection instructions</a>
          </section>
        </article>
      </main>
    </div>
  );
}
