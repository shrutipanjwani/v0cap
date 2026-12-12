'use client';

import { useState } from 'react';
import { marketBase } from '@market-reps/arena-contract';
import type { ArenaMarket, PaperCampaign, PaperCampaignReview, Thesis, ThesisTrial } from '@market-reps/arena-contract';

export type CampaignSetup = { durationSeconds: number; intervalHours: number; roundLimit: number; repeatTrialId?: string };

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
const quantity = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
const time = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function CampaignResults({ campaign, review, openRound }: {
  campaign: PaperCampaign; review?: PaperCampaignReview; openRound: (id: string) => void;
}) {
  const { lock, runs, status } = campaign;
  const done = runs.filter(run => run.status === 'complete').length;
  const recording = runs.some(run => run.status === 'recording');
  const reconciled = review?.rounds.filter(round => round.funded).length ?? 0;
  const next = review?.nextRunAt;
  const label = { active: 'Scheduled', complete: 'Schedule complete', stopped: 'Stopped', expired: 'Scheduling window ended' }[status];
  return <>
    <p role="status"><strong>{recording ? 'Recording a paper round' : label}</strong> · {done} of {lock.roundLimit} rounds completed · {reconciled} funding-reconciled
      {done > 0 && <> · <a href="#capital-heading">View Capital Readiness</a></>}</p>
    <p>{status === 'active' && next !== undefined && (next <= Date.now() && !recording ? 'Waiting for the Phoenix recorder. ' : `Next capture ${time(next)} or later. `)}
      {money.format(lock.execution.notionalUsd)} per entry · {lock.durationSeconds / 60} min per round · 1s cutoff</p>
    <div className="campaign-fingerprints" aria-label="Frozen strategy fingerprints">
      {lock.variants.map(variant => <span key={variant.ruleFingerprint}>{variant.name} <code title={variant.ruleFingerprint}>{variant.ruleFingerprint?.slice(0, 8)}</code></span>)}
    </div>
    {runs.length > 0 && <div className="campaign-results">
      {runs.map((run, index) => {
        const result = review?.rounds.find(round => round.id === run.id);
        return <article key={run.id} className="forward-variant">
          <header><strong>Round {index + 1} <span>· {time(run.startedAt)}</span></strong>
            {result && <button type="button" className="review-link" onClick={() => openRound(run.id)}>Inspect round {index + 1}</button>}</header>
          {result ? <table aria-label={`Campaign round ${index + 1} results`}>
            <thead><tr><th scope="col">Strategy</th><th scope="col">{result.funded ? 'Entry filled' : 'Replay entry filled'}</th>
              <th scope="col">Rule skip windows</th><th scope="col">Realized P&amp;L after fees and funding</th></tr></thead>
            <tbody>{result.variants.map((row, i) => <tr key={lock.variants[i].ruleFingerprint}>
              <th scope="row">{lock.variants[i].name}</th>
              <td>{row.requested > 0 ? <>{percent.format(row.filled / row.requested)}<br />{quantity.format(row.filled)} / {quantity.format(row.requested)} {marketBase(lock.execution.market)}</> : 'No priced entries'}</td>
              <td>{row.ruleSkipWindows}</td>
              <td>{!result.funded ? 'Funding pending' : row.realizedAfterFundingUsd === null ? 'No fills' : money.format(row.realizedAfterFundingUsd)}</td>
            </tr>)}</tbody>
          </table> : <p>{run.status === 'recording' ? 'Capturing fresh Phoenix data.' : run.error ?? 'Loading round evidence.'}</p>}
        </article>;
      })}
    </div>}
  </>;
}

export default function PaperCampaignPanel({ campaign, review, latestTrial, variants, market, notionalUsd, busy, start, stop, openRound }: {
  campaign?: PaperCampaign; review?: PaperCampaignReview; latestTrial?: ThesisTrial; variants: Thesis['variants']; market: ArenaMarket;
  notionalUsd: number; busy: boolean; start: (setup: CampaignSetup) => void; stop: (id: string) => void; openRound: (id: string) => void;
}) {
  const [source, setSource] = useState('locked');
  const [roundLimit, setRoundLimit] = useState(3);
  const [intervalHours, setIntervalHours] = useState(12);
  const [durationSeconds, setDurationSeconds] = useState(900);
  const lockedPair = latestTrial?.execution && latestTrial.variants.length === 2 && latestTrial.variants.every(variant => variant.ruleFingerprint) ? latestTrial : undefined;
  const hasDraftPair = variants.length === 2;
  const picked = lockedPair && (source === 'locked' || !hasDraftPair) ? lockedPair : undefined;
  const active = campaign?.status === 'active';
  if (!campaign && !lockedPair && !hasDraftPair) return null;

  return <section className="thesis-progress paper-campaign" aria-labelledby="paper-campaign-title">
    <div className="capital-header"><div><h3 id="paper-campaign-title">Paper campaign</h3>
      {!campaign && <p>Lock two strategies once and test them across fresh Phoenix rounds.</p>}</div>
      {active && <button type="button" className="review-link" disabled={busy} onClick={() => stop(campaign.lock.id)}>Stop future rounds</button>}
    </div>
    {campaign && <CampaignResults campaign={campaign} review={review?.id === campaign.lock.id ? review : undefined} openRound={openRound} />}
    {!active && (lockedPair || hasDraftPair) && <form onSubmit={event => {
      event.preventDefault();
      start({ durationSeconds, intervalHours, roundLimit, repeatTrialId: picked?.id });
    }}>
      <div className="campaign-settings">
        {lockedPair && hasDraftPair && <label className="thesis-field">Strategy source
          <select value={picked ? 'locked' : 'drafts'} onChange={event => setSource(event.target.value)}>
            <option value="locked">Last locked pair</option><option value="drafts">Current proposals</option>
          </select>
        </label>}
        <label className="thesis-field">Rounds
          <select value={roundLimit} onChange={event => setRoundLimit(Number(event.target.value))}>
            {[2, 3, 4, 5].map(count => <option key={count} value={count}>{count} rounds</option>)}
          </select>
        </label>
        <label className="thesis-field">Time between starts
          <select value={intervalHours} onChange={event => setIntervalHours(Number(event.target.value))}>
            {[1, 6, 12, 24].map(hours => <option key={hours} value={hours}>{hours} {hours === 1 ? 'hour' : 'hours'}</option>)}
          </select>
        </label>
        <label className="thesis-field">Capture per round
          <select value={durationSeconds} onChange={event => setDurationSeconds(Number(event.target.value))}>
            {[180, 300, 900].map(seconds => <option key={seconds} value={seconds}>{seconds / 60} minutes</option>)}
          </select>
        </label>
      </div>
      <div className="lab-actions campaign-start">
        <button type="submit" className="button primary" disabled={busy || latestTrial?.status === 'recording'}>Lock and start campaign</button>
        <span>{(picked?.variants ?? variants).map(variant => variant.name).join(' vs ')} · {market} · {money.format(picked?.execution?.notionalUsd ?? notionalUsd)} per entry · 1s cutoff</span>
      </div>
    </form>}
  </section>;
}
