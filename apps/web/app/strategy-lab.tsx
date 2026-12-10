'use client';

import { useEffect, useState } from 'react';
import { describeLabRule, labSignals, starterLabKinds } from '@market-reps/arena-contract';
import type { LabDraft, LabKind, LabReport } from '@market-reps/arena-contract';
import { getLabExample, lockLabDrafts, replayLabDrafts } from './arena-api';
import StrategyLabChart, { labColors } from './strategy-lab-chart';
import { compareLabVersions, labStorageKey, nextLabVersion, readLabVersions } from './lab-versions';
import type { LabVersions } from './lab-versions';

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const clock = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium', timeZone: 'UTC' });
const supportedPrompt = /^(?:give me|draft|create|show me|generate)\s+(?:five|5)\s+(?:perp\s+)?strateg(?:ies|y drafts)[.!?]*$/i;

export default function StrategyLab() {
  const [prompt, setPrompt] = useState('');
  const [drafts, setDrafts] = useState<LabDraft[]>([]);
  const [report, setReport] = useState<LabReport>();
  const [locked, setLocked] = useState<{ id: string; commitment: string }>();
  const [selected, setSelected] = useState<LabKind>('momentum');
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [versions, setVersions] = useState<LabVersions>();

  useEffect(() => {
    const controller = new AbortController();
    const saved = readLabVersions();
    if (saved) { setVersions(saved); setReport(saved.latest.report); }
    else getLabExample(controller.signal).then(setReport).catch(() => {});
    return () => controller.abort();
  }, []);

  function openDrafts(source?: LabReport) {
    setDrafts(source ? source.series.map(row => ({ ...row.draft })) :
      starterLabKinds.map(kind => ({ kind, threshold: labSignals[kind].threshold })));
    setLocked(undefined);
    setError('');
    setStatus(source ? 'Revision ready. Change a rule and lock again.' : 'Five drafts ready to review.');
  }

  function generate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supportedPrompt.test(prompt.trim())) {
      setError('Try “give me 5 strategies” to open the five supported rule families.');
      return;
    }
    openDrafts();
  }

  async function lock() {
    setBusy(true);
    setError('');
    try {
      const result = await lockLabDrafts(drafts);
      setLocked(result);
      setStatus('Rules locked. Replay is ready.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The drafts could not be locked.'); }
    finally { setBusy(false); }
  }

  async function run() {
    if (!locked) return;
    setBusy(true);
    setError('');
    try {
      const result = await replayLabDrafts(locked.id);
      setReport(result);
      setIndex(0);
      const updated = nextLabVersion(versions, result);
      setVersions(updated);
      setLocked(undefined);
      setDrafts([]);
      try {
        localStorage.setItem(labStorageKey, JSON.stringify(updated));
        setStatus(`Replay complete. v${updated.latest.number} saved in this browser.`);
      } catch { setStatus('Replay complete. Browser storage is unavailable.'); }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Replay could not run.');
      setLocked(undefined);
    } finally { setBusy(false); }
  }

  const window = report?.windows[index];
  const decision = window?.decisions.find(row => row.kind === selected);
  const baseline = window?.decisions.find(row => row.kind === 'momentum');
  const active = report?.series.find(series => series.draft.kind === selected);
  const previous = versions?.previous;
  const revision = previous && report ? compareLabVersions(previous.report, report, selected) : undefined;
  const changed = previous && report ? report.series.filter(({ draft }) =>
    previous.report.series.find(row => row.draft.kind === draft.kind)?.draft.threshold !== draft.threshold) : [];

  return <section className="lab" aria-labelledby="lab-title">
    <header className="lab-header"><div><h2 id="lab-title">Strategy Lab</h2><p>Draft rules, lock the set, and replay them together.</p></div><span>SOL-PERP · PHOENIX</span></header>
    {versions && report && !drafts.length && <div className="lab-resume">
      <div><strong>Continue from v{versions.latest.number}</strong><p>Use the rules from your last replay as the starting point.</p></div>
      <button type="button" disabled={busy} onClick={() => openDrafts(report)}>Draft a revision</button>
    </div>}
    <form className="lab-prompt" onSubmit={generate}>
      <label htmlFor="lab-request">What should we test?</label>
      <div><input id="lab-request" value={prompt} onChange={event => setPrompt(event.target.value)} maxLength={140} placeholder="Give me 5 strategies" disabled={busy} />
        <button type="submit" disabled={busy}>Draft strategies</button></div>
    </form>
    {!versions && !drafts.length && <button type="button" className="lab-secondary lab-starter" disabled={busy} onClick={() => openDrafts()}>Load the five-strategy starter</button>}
    {error && <p className="lab-feedback lab-error" role="alert">{error}</p>}
    {status && <p className="lab-feedback" role="status">{status}</p>}
    {drafts.length > 0 && <div className="lab-review" aria-label="Review draft rules">
      {drafts.map((draft, i) => <div className="lab-draft" key={draft.kind}>
        <label htmlFor={`draft-${draft.kind}`}>{labSignals[draft.kind].name}<small>{describeLabRule(draft)}</small></label>
        <input id={`draft-${draft.kind}`} type="number" value={draft.threshold || ''} min={labSignals[draft.kind].min} max={labSignals[draft.kind].max}
          step={labSignals[draft.kind].step} disabled={busy || Boolean(locked)} onChange={event => {
            setDrafts(previous => previous.map((row, j) => j === i ? { ...row, threshold: Number(event.target.value) } : row));
          }} />
      </div>)}
      <div className="lab-actions">{locked ? <>
        <button type="button" disabled={busy} onClick={() => void run()}>{busy ? 'Working…' : 'Run replay'}</button>
        <button type="button" className="lab-secondary" disabled={busy} onClick={() => { setLocked(undefined); setStatus(''); }}>Edit drafts</button>
        <span title={locked.commitment}>Lock {locked.commitment.slice(0, 10)}</span>
      </> : <button type="button" disabled={busy} onClick={() => void lock()}>{busy ? 'Locking…' : 'Lock five rules'}</button>}</div>
    </div>}
    {report && <section className="lab-result" id="lab-results" aria-label="Strategy replay results">
      <div className="lab-meta"><h4>{versions ? `v${versions.latest.number} · Saved replay` : 'Recorded example'}</h4><span>{report.comparableWindows} of {report.windows.length} shared windows · 1s book cutoff</span></div>
      <div className="lab-workspace">
        <div className="lab-plot">
          <p>Realized paper P&L after taker fees</p>
          <StrategyLabChart report={report} selected={selected} index={index} onIndex={setIndex} />
          {window && <label className="lab-scrub">Inspect window {index + 1} <input type="range" min={0} max={Math.max(0, report.windows.length - 1)} value={index}
            onChange={event => setIndex(Number(event.target.value))} /></label>}
        </div>
        <div className="lab-variants" aria-label="Replay strategies">
          {report.series.map(series => <button type="button" key={series.draft.kind} aria-pressed={selected === series.draft.kind}
            onClick={() => setSelected(series.draft.kind)} style={{ borderLeftColor: labColors[series.draft.kind] }}>
            <span>{labSignals[series.draft.kind].name}</span><strong>{series.netPnlUsd === null ? 'Unscored' : dollars.format(series.netPnlUsd)}</strong>
            <small>{series.closed} closed · {series.flat} flat</small>
          </button>)}
        </div>
      </div>
      {decision && active && window && <div className="lab-detail">
        <div><h4>{labSignals[selected].name} · {clock.format(window.startAt)} UTC</h4><p>{describeLabRule(active.draft)}</p><p>{decision.reason}</p>
          {window.comparable && selected !== 'momentum' && decision.result === 'flat' && baseline?.result === 'closed' && baseline.netPnlUsd !== null &&
            <p>Momentum traded in this window · {dollars.format(baseline.netPnlUsd)} net · {dollars.format(baseline.feesUsd)} fees</p>}
        </div>
        <div><strong>{decision.result === 'closed' && decision.netPnlUsd !== null ? dollars.format(decision.netPnlUsd) : decision.result === 'flat' ? 'Stayed flat' : 'Unscored'}</strong>
          <small>{window.observations} shared observations · {window.comparable ? 'Included in comparison' : 'Outside shared results'}</small>
          {active.closed > 0 && <small>Simulated fees {dollars.format(active.feesUsd)}</small>}
          {active.drawdownUsd !== null && <small>Closed-trade drawdown {dollars.format(active.drawdownUsd)}</small>}
        </div>
      </div>}
      {previous && <details className="lab-revision" open>
        <summary>What changed since v{previous.number}?</summary>
        {changed.map(({ draft }) => {
          const prior = previous.report.series.find(row => row.draft.kind === draft.kind)?.draft;
          return <p key={draft.kind}>{labSignals[draft.kind].name} · {prior?.threshold} → {draft.threshold} {labSignals[draft.kind].unit}</p>;
        })}
        {revision && <p>{labSignals[selected].name} · {dollars.format(revision.deltaUsd)} change in paper P&amp;L across {revision.matched} matched windows</p>}
        {!revision && <p>Shared scored windows are needed to compare these revisions.</p>}
      </details>}
      <p className="lab-footnote">Paper replay. Funding is outside this result. Capital qualification requires more forward evidence.</p>
      {report.context.status === 'available' && <p className="lab-footnote">Shared CoinGecko snapshot · {report.context.venues.length} perp venues · {clock.format(report.context.receivedAt)} UTC</p>}
    </section>}
  </section>;
}
