'use client';

import { useEffect, useState } from 'react';
import type { PerpForwardSummary, SpotFlowEvidence, StrategyReplayReport, StrategyRun } from '@market-reps/arena-contract';
import { getPerpForwardExample, getStrategyExample } from './arena-api';
import PerpCohortPanel from './perp-cohort-panel';
import StrategyLab from './strategy-lab';
import ThesisPanel from './thesis-panel';

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const amount = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const compactUsd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });
const marketRate = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const trialDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const trialTime = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC' });
const pools: Record<string, string> = { '3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv': 'Raydium', 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE': 'Orca' };
const variants = { momentum: 'Momentum', 'momentum-spot-flow': 'Momentum + spot flow', 'momentum-perp-flow': 'Momentum + perp trade flow' };
const resultLabel: Record<StrategyRun['result'], string> = {
  waiting: 'Waiting for evidence', filtered: 'Skipped by rule', unfilled: 'Entry unfilled', incomplete: 'Incomplete trial', closed: 'Position closed',
};

function RunCard({ run }: { run: StrategyRun }) {
  return (
    <article className="card strategy-card">
      <div className="strategy-card-head">
        <h3>{variants[run.variant]}</h3>
        <span className="replay-status" data-status={run.result === 'closed' ? 'filled' : 'incomplete-evidence'}>{resultLabel[run.result]}</span>
      </div>
      <p className="strategy-net">{run.netPnlUsd === null ? 'No closed P&L' : dollars.format(run.netPnlUsd)}</p>
      {run.netPnlUsd !== null && <p className="strategy-caption">Simulated P&L after taker fees</p>}
      <p className="strategy-reason">{run.reason}</p>
      {run.positionSol > 0 && <p className="strategy-reason">Open exposure · {amount.format(run.positionSol)} SOL</p>}
      {(run.entry || run.exit) && (
        <details className="evidence">
          <summary>Inspect orders <span aria-hidden="true">+</span></summary>
          <dl className="strategy-orders">
            {([['Entry', run.entry], ['Exit', run.exit]] as const).map(([label, fill]) => fill && (
              <div key={label}><dt>{label}</dt><dd>{amount.format(fill.filledSol)} / {amount.format(fill.requestedSol)} SOL · {dollars.format(fill.feeUsd)} fee<br />Phoenix slot {fill.slot} · {fill.bookAgeMs}ms book age</dd></div>
            ))}
          </dl>
        </details>
      )}
    </article>
  );
}

function describeSpot(row: SpotFlowEvidence, at: number) {
  if (row.status === 'stale-trades' && row.lastTradeAt !== null) return `Latest indexed trade was ${Math.round((at - row.lastTradeAt) / 1_000)}s old at the trigger.`;
  if (row.status === 'window-uncovered') return 'The trade page did not cover the full signal window.';
  if (row.status === 'usable' && row.buyShare !== null && row.volumeUsd !== null) return `${(row.buyShare * 100).toFixed(0)}% buy volume across ${dollars.format(row.volumeUsd)} of trades.`;
  if (row.status === 'usable') return 'This pool covered the window. The flow signal requires both pools.';
  return 'Usable spot evidence was unavailable.';
}

function ForwardResults({ report }: { report: PerpForwardSummary }) {
  const { trials, comparison, phoenix, context } = report;
  const comparable = comparison.comparableTrials > 0;
  return (
    <>
      <div className="strategy-forward-heading">
        <p>Rules locked before capture · {report.windowMs / 1_000}s windows · 1s book cutoff</p>
        <strong>{comparison.comparableTrials} of {trials.length} comparable</strong>
      </div>
      <div className="strategy-cards">
        {([['momentum', comparison.momentumPnlUsd], ['momentum-perp-flow', comparison.perpFlowPnlUsd]] as const).map(([variant, pnl]) => {
          const triggeredRuns = trials.filter(trial => trial.opportunity).flatMap(trial => trial.runs.filter(run => run.variant === variant));
          const closed = triggeredRuns.filter(run => run.result === 'closed').length;
          const blocked = triggeredRuns.filter(run => run.result === 'waiting').length;
          const stayedFlat = variant === 'momentum-perp-flow' && trials.filter(trial => trial.outcome === 'comparable')
            .every(trial => trial.runs.some(run => run.variant === variant && run.result === 'filtered'));
          const caption = comparable
            ? stayedFlat ? 'Stayed flat in every comparable window' : 'Simulated P&L after taker fees in comparable windows'
            : `${closed} closed ${closed === 1 ? 'position' : 'positions'}${blocked > 0 ? ` · ${blocked} waiting for evidence` : ''}`;
          return (
            <article key={variant} className="card strategy-card">
              <div className="strategy-card-head"><h3>{variants[variant]}</h3></div>
              <p className="strategy-net">{pnl !== null ? dollars.format(pnl) : <span className="strategy-empty">No paired result</span>}</p>
              <p className="strategy-caption">{caption}</p>
            </article>
          );
        })}
      </div>
      <p className="strategy-qualification">{comparable ? 'This pilot records how the strategies behaved in these windows. Capital qualification needs more forward evidence.' : 'No ranking yet. Arena needs paired results before it can recommend a version for further evaluation.'}</p>
      <div className="strategy-trial-list">
        {trials.map(({ startAt, endAt, outcome, runs, opportunity }) => (
          <article className="strategy-trial" key={startAt}>
            <div className="strategy-trial-window">
              <h3>{trialTime.format(startAt)}–{trialTime.format(endAt)} UTC</h3>
              <p>{trialDate.format(startAt)} · {outcome === 'comparable' ? 'Comparable' : outcome === 'no-signal' ? 'No momentum trigger observed' : 'Comparison unavailable'}</p>
            </div>
            {runs.map(run => (
              <div key={run.variant} className="strategy-trial-run">
                <h4>{variants[run.variant]}</h4>
                <p>{run.netPnlUsd !== null ? dollars.format(run.netPnlUsd) : run.result === 'filtered' ? 'Stayed flat' : outcome === 'no-signal' ? 'No trade' : resultLabel[run.result]}</p>
                {(run.result === 'incomplete' || run.result === 'unfilled') && <small>{run.reason}</small>}
                {run.variant === 'momentum-perp-flow' && opportunity && <small>{opportunity.flow.status === 'usable' && opportunity.flow.volumeUsd !== null
                  ? `${dollars.format(opportunity.flow.volumeUsd)} in qualifying fills${opportunity.flow.volumeUsd > 0 ? ` · ${Math.round((opportunity.flow.buyShare ?? 0) * 100)}% buys` : ''}`
                  : run.reason}</small>}
              </div>
            ))}
          </article>
        ))}
      </div>
      <div className="strategy-sharing">
        <span>{phoenix.websocketBooks + phoenix.snapshotBooks} Phoenix books · {report.flow.successfulPolls} captured fill pages
          {report.flow.recoveredTriggers ? ` · ${report.flow.recoveredTriggers} ${report.flow.recoveredTriggers === 1 ? 'trigger' : 'triggers'} kept usable after a failed refresh` : ''}</span>
        <a href="/api/perp-forward-example" target="_blank" rel="noreferrer">Public trial report ↗</a>
      </div>
      <details className="evidence strategy-evidence">
        <summary>CoinGecko · Cross-venue perp context <span aria-hidden="true">+</span></summary>
        {context.status === 'available' ? <>
          <p className="strategy-caption">Recorded at {trialTime.format(context.receivedAt)} UTC. The two strategies used the same Phoenix inputs.</p>
          <dl className="strategy-orders">
            {context.venues.map(venue => <div key={venue.exchange}><dt>{venue.exchange}</dt>
              <dd>{venue.openInterestUsd !== null ? `${compactUsd.format(venue.openInterestUsd)} open interest` : 'Open interest unavailable'}<br />
                {venue.fundingRate !== null ? `Funding ${marketRate.format(venue.fundingRate)}` : 'Funding unavailable'}{venue.basis !== null ? ` · Basis ${marketRate.format(venue.basis)}` : ''}</dd></div>)}
          </dl>
        </> : <p className="strategy-caption">A cross-venue snapshot was unavailable for this run.</p>}
      </details>
    </>
  );
}

function EarlierReplay() {
  const [report, setReport] = useState<StrategyReplayReport>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [copy, setCopy] = useState('');
  const opportunity = report?.opportunity;

  useEffect(() => {
    const controller = new AbortController();
    getStrategyExample(controller.signal).then(setReport).catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [retry]);

  async function shareSummary(replay: StrategyReplayReport) {
    const results = replay.runs.map(run => `${variants[run.variant]} · ${run.netPnlUsd === null ? resultLabel[run.result] : `${dollars.format(run.netPnlUsd)} simulated net P&L`}`);
    const summary = ['v0cap.trade · Public SOL-PERP paper trial', ...results, 'Qualification · Insufficient evidence', `Evidence ID · ${replay.evidenceSha256}`].join('\n');
    try {
      await navigator.clipboard.writeText(summary);
      setCopy('Summary copied.');
    } catch {
      setCopy('Clipboard unavailable. Open the example report below.');
    }
  }

  return (
    <details className="evidence strategy-evidence strategy-earlier">
      <summary>Optional spot-flow experiment <span aria-hidden="true">+</span></summary>
      {!report && <div className="replay-loading">
        <p role="status">{error ? 'The recorded strategy trial could not load.' : 'Loading the strategy trial…'}</p>
        {error && <button type="button" className="review-link" onClick={() => { setError(false); setRetry(value => value + 1); }}>Try again</button>}
      </div>}
      {report && <>
        <div className="strategy-cards">{report.runs.map(run => <RunCard key={run.variant} run={run} />)}</div>
        <p className="strategy-qualification">One recorded opportunity is too little evidence to rank the strategies or allocate capital.</p>
        {opportunity && <details className="evidence strategy-evidence">
          <summary>See the signal evidence <span aria-hidden="true">+</span></summary>
          <dl className="strategy-orders">
            <div><dt>Phoenix momentum</dt><dd>{opportunity.momentumBps.toFixed(2)} bps over {report.spec.momentumWindowMs / 1_000}s · trigger {report.spec.momentumBps} bps</dd></div>
            {opportunity.spot.map(row => <div key={row.pool}><dt>CoinGecko · {pools[row.pool] ?? row.pool}</dt><dd>{describeSpot(row, opportunity.at)}</dd></div>)}
          </dl>
        </details>}
        <div className="strategy-sharing">
          <span>Public example · {report.bookCount} Phoenix books · {report.spotPollCount} CoinGecko polls</span>
          <div><button type="button" className="review-link" onClick={() => void shareSummary(report)}>Copy summary</button><a href="/api/forward-example" target="_blank" rel="noreferrer">Spot forward results ↗</a></div>
          {copy && <span role="status">{copy}</span>}
        </div>
      </>}
    </details>
  );
}

export default function StrategyArena() {
  const [report, setReport] = useState<PerpForwardSummary>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    getPerpForwardExample(controller.signal).then(setReport).catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [retry]);

  return (
    <section id="strategy-arena" className="strategy-arena" aria-label="Strategy Lab workspace">
      <ThesisPanel />
      <details className="evidence strategy-evidence" id="example-strategy-lab">
        <summary>Explore the example strategy lab <span aria-hidden="true">+</span></summary>
        <StrategyLab />
      </details>
      <details className="evidence strategy-evidence" id="forward-evidence">
      <summary>Forward trial evidence <span aria-hidden="true">+</span></summary>
      {report ? <ForwardResults report={report} /> : <div className="replay-loading">
        <p role="status">{error ? 'The forward trials could not load.' : 'Loading forward trials…'}</p>
        {error && <button type="button" className="review-link" onClick={() => { setError(false); setRetry(value => value + 1); }}>Try again</button>}
      </div>}
      <PerpCohortPanel cohort={report?.cohort} />
      <EarlierReplay />
      </details>
    </section>
  );
}
