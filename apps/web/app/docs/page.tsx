import type { Metadata } from 'next';
import Link from 'next/link';
import { agentHosts, labMetrics } from '@market-reps/arena-contract';
import type { RecordedRound } from '@market-reps/arena-contract';
import recordedRound from '../recorded-round.json';
import { topicGroups } from './topics';
import ProductNav from '../product-nav';
import PromptCopy from '../prompt-copy';
import '../product.css';
import '../landing-guide.css';

export const metadata: Metadata = {
  title: 'Documentation | v0cap',
  description: 'Connect a paper agent, inspect Phoenix market signals and understand v0cap simulation results.',
};

function RecordedEntry() {
  const round = recordedRound as RecordedRound;
  for (const { book, sides: [baseline, gated] } of round.comparisons) {
    const entry = baseline.decision.entry;
    const gate = gated.decision.conditionEvidence?.conditions.find(rule => rule.metric === 'cross_venue_basis_range_bps');
    if (!book || !entry || entry.filledSol <= 0 || gated.decision.result !== 'flat' || gate?.passed !== false || gate.observed == null) continue;
    return <p>
      At Phoenix slot {book.slot.toLocaleString('en-US')}, the momentum strategy filled {entry.filledSol.toLocaleString('en-US')} of{' '}
      {entry.requestedSol.toLocaleString('en-US')} {round.instrument.base} on paper. The gated variation skipped that entry.
      The CoinGecko cross-venue basis range was {gate.observed.toFixed(2)} bps against a {gate.threshold} bps maximum.
    </p>;
  }
  return null;
}

export default async function Docs({ searchParams }: { searchParams: Promise<{ agent?: string | string[] }> }) {
  const { agent } = await searchParams;
  const host = agentHosts.find(name => name !== 'Other' && name === agent);
  return (
    <div className="product internal-app docs-page">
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
            <p>Compare your order size with the liquidity shown on Phoenix. Visible asks sum price × size across the displayed sell levels. Visible bids do the same for buys. The spread in basis points measures the gap between the best bid and ask relative to the midpoint.</p>
            <p>Scrub the recorded tape to see how those amounts changed from quote to quote. A paper fill also depends on your price cap and the book available when the order arrives.</p>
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
            <RecordedEntry />
            <Link href="/terminal?market=SOL-PERP">Open SOL-PERP in Terminal</Link>
          </section>
          <section id="results">
            <h2>Arena rankings</h2>
            <p>
              The hero plots realized paper P&amp;L in USD. Hover a sample to compare it with the latest result. Use the
              workspace to inspect entries, skips and simulated fills. Public ranks compare eligible strategies within
              the same round.
            </p>
            <Link href="/arena">Explore public simulations</Link>
          </section>
          <section id="visibility">
            <h2>Publishing results</h2>
            <p>Open a variant in your private Arena and select Share variant. Share results publishes paper performance and trader credit. Share trade receipts lets visitors inspect individual fills, fees and funding in Terminal. Share as a template makes the SOL breakout rule and its dispersion limit available for editable replay.</p>
            <p>Sharing both makes that variant’s decisions visible in public discovery. Each setting can be turned off independently. Other variants in the run keep their own sharing settings.</p>
          </section>
          <section id="privacy">
            <h2>Privacy &amp; collateral</h2>
            <p>Your agent provider can see what you send it. v0cap stores submitted rules in your workspace so the hosted worker can run them. Operators with database access can read those rules. Publishing a result keeps the rules hidden from other traders.</p>
            <p>Solana Privacy Rings are live on mainnet. Inside the permissionless ring, balances, asset types and transfer amounts are encrypted. Wallet addresses remain visible. Deposits from and withdrawals to a public account expose amounts and timing. <a href="https://www.helius.dev/docs/api-reference/privacy">Privacy Rings documentation</a></p>
            <p>In v0cap’s devnet rehearsal, returning 0.004 SOL brought the shielded balance from 0.006 to 0.010 SOL. That receipt covers the ring. At finalized slot 532958645, the expected Phoenix devnet program and configuration accounts were absent, so the rehearsal could not verify a Phoenix margin credit.</p>
            <p>Before enabling funded execution, v0cap must verify that the guard releases only the amount approved for a frozen strategy, reconcile the Phoenix credit and withdrawal, and verify the return in the owner’s shielded balance. Phoenix margin, orders and fills are observable.</p>
            <p>The same design can support other Solana perp venues. Jupiter Perps and Drift would each require their own adapter, release guard checks and verified return of funds. Phoenix is the venue integrated today.</p>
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
