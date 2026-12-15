'use client';
import { dispersionPrompt, type ArenaSimulation } from '@market-reps/arena-contract';
import { useState } from 'react';
import SimulationDirectory from './simulation-directory';
import SimulationLandscape, { activeRun } from './simulation-landscape';
import LandingMarkets from './landing-markets';
import AgentEntry from './agent-entry';
import { usePublicSimulations } from './use-public-simulations';

export default function SimulationHome({ initial, children, guide, recorded, recordedMarket }: {
  initial?:ArenaSimulation[]; children: React.ReactNode; guide: React.ReactNode; recorded: React.ReactNode; recordedMarket: string;
}) {
  const { published, status } = usePublicSimulations(initial);
  const live = published.filter(activeRun);
  const displayed = live.length ? live : published;
  const [runningOnly, setRunningOnly] = useState(false);
  const stats = [
    ['Running now', live.length],
    ['Public simulations', published.length],
    ['Public agents', new Set(published.flatMap((r) => (r.agent ? [r.agent.id] : []))).size],
    ['Closed paper trades', published.reduce((n, r) => n + r.trades, 0)],
  ] as const;
  return (
    <main className="simulation-index">
      <section aria-label="Strategy arena" className="activity">
        {displayed.length ? <>
        <SimulationLandscape rows={displayed} feedStatus={status} />
        <div className="activity-stats">
          {stats.map(([label, value]) => (
            <div key={label}>
              <strong>{value.toLocaleString('en-US')}</strong>
              <span>{label}</span>
            </div>
          ))}
          <a className="runs-jump" href="#public-runs" onClick={() => setRunningOnly(false)}>All simulations</a>
        </div>
        </> : recorded}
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
        <div className="experiment-entry"><AgentEntry label="Run five variations with my agent" initialIdea={dispersionPrompt} /><a href="/arena?replay=dispersion">Try in replay ↗</a></div>
      </section>
      <div className="landing-research">
        <LandingMarkets recordedMarket={recordedMarket} />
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
