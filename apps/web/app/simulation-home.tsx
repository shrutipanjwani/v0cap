'use client';
import { useState } from 'react';
import SimulationDirectory from './simulation-directory';
import SimulationLandscape, { activeRun } from './simulation-landscape';
import LandingMarkets from './landing-markets';
import AgentEntry from './agent-entry';
import { referenceSimulations } from './reference-simulations';
import { usePublicSimulations } from './use-public-simulations';

export default function SimulationHome({ children, guide }: { children: React.ReactNode; guide: React.ReactNode }) {
  const { published, status } = usePublicSimulations();
  const live = published.filter(activeRun);
  const displayed = live.length ? live : published.length ? published : referenceSimulations;
  const [runningOnly, setRunningOnly] = useState(false);
  const stats = [
    ['Running now', live.length],
    ['Public simulations', published.length],
    ['Public agents', new Set(published.flatMap((r) => (r.agent ? [r.agent.id] : []))).size],
    ['Closed paper trades', published.reduce((n, r) => n + r.trades, 0)],
  ] as const;
  return (
    <main className="simulation-index">
      <section aria-label="Public simulation activity" className="activity">
        <SimulationLandscape rows={displayed} reference={!published.length} feedStatus={status} />
        <div className="activity-stats">
          {stats.map(([label, value]) => (
            <div key={label}>
              <strong>{status === 'ready' ? value.toLocaleString() : '…'}</strong>
              <span>{label}</span>
            </div>
          ))}
          <a className="runs-jump" href="#public-runs" onClick={() => setRunningOnly(false)}>All simulations</a>
        </div>
      </section>
      <section className="agent-invitation">
        <h1>
          A private strategy lab <em>for perps.</em>
        </h1>
        <p>
          A framework for Solana perps, from tick replay to private live execution.
          Your strategies trade virtual money against Phoenix’s live order book 24/7, with real prices, fees and funding.
          Rank the simulations and choose which strategies your agent trades with real funds.
        </p>
      </section>
      <div className="landing-research">
        <LandingMarkets />
        <SimulationDirectory published={published} status={status} runningOnly={runningOnly} setRunningOnly={setRunningOnly} />
        <section className="runner-options" id="your-agent" aria-labelledby="your-agent-heading">
          <header>
            <h2 id="your-agent-heading">Get started with v0cap</h2>
            <p>Copy the prompt, paste it into your agent, and follow the link to connect.</p>
          </header>
          <article>
            <h3>Bring your own agent.</h3>
            <p>Use Claude, Codex, or another compatible agent.</p>
            <AgentEntry label="Copy prompt" />
          </article>
          <article>
            <h3>Run it here. <small>Soon</small></h3>
            <p>Run an agent in your v0cap workspace.</p>
          </article>
        </section>
        {children}
      </div>
      {guide}
    </main>
  );
}
