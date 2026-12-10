'use client';

import { useEffect, useState } from 'react';
import { describeLabRule, labRulePayload, labSignals, remainingLabExposure, starterLabKinds, summarizeLabExecution } from '@market-reps/arena-contract';
import type { LabKind, LabReport, Thesis, ThesisTrial, ThesisVariant } from '@market-reps/arena-contract';
import CapitalReadinessPanel from './capital-readiness';
import StrategyLabChart, { labColors } from './strategy-lab-chart';

type Connection = { id: string; token: string; seen: number };
const key = 'v0cap.thesis.v1';
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const qty = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
const fillPercent = (fraction: number) => fraction > 0 && fraction < 0.001 ? '<0.1%' : fraction > 0.999 && fraction < 1 ? '>99.9%' : percent.format(fraction);
const localTime = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const endpoint = (id: string) => '/api/theses/' + encodeURIComponent(id);

async function request<T>(path: string, token?: string, body?: unknown, signal?: AbortSignal, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body), signal,
  });
  const json = await response.json();
  if (!response.ok) throw new Error(json.error || 'v0cap could not complete the request.');
  return json as T;
}

async function readEvents(response: Response, onVersion: (version: number) => Promise<void>) {
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (!reader) return;
  let pending = '';
  try {
    while (true) {
      const data = await reader.read();
      if (data.done) return;
      pending += data.value;
      const frames = pending.split('\n\n');
      pending = frames.pop() ?? '';
      for (const frame of frames) {
        const version = /^event: thesis\ndata: (\d+)$/.exec(frame)?.[1];
        if (version) await onVersion(Number(version));
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function LockedRules({ trial }: { trial: ThesisTrial }) {
  const lockedAt = localTime(trial.lockedAt);
  const dateTime = new Date(trial.lockedAt).toISOString();
  const shortHash = (hash: string) => `sha256: ${hash.slice(0, 8)}…${hash.slice(-4)}`;
  return (
    <div className="thesis-locks">
      {trial.variants.map(({ name, draft, ruleFingerprint, rulePayload }) => (
        <details className="thesis-lock" key={draft.kind}>
          <summary>
            <strong>{name}</strong>
            <span className="thesis-lock-meta"><span className="thesis-lock-badge">Locked</span><time dateTime={dateTime}>{lockedAt}</time>
              {ruleFingerprint && <code title={ruleFingerprint}>{shortHash(ruleFingerprint)}</code>}</span>
          </summary>
          <p>{describeLabRule(draft)}</p>
          {ruleFingerprint && <dl>
            <div><dt>Rule fingerprint</dt><dd><code>{ruleFingerprint}</code></dd></div>
            <div><dt>Hashed rule payload</dt><dd><code>{rulePayload ?? JSON.stringify(labRulePayload(draft))}</code></dd></div>
          </dl>}
          {!ruleFingerprint && <p>Trial commitment <code>{trial.commitment}</code></p>}
        </details>
      ))}
      {trial.execution && <p className="thesis-note">Locked execution · {usd.format(trial.execution.notionalUsd)} target · {trial.execution.capBps} bps price cap · {trial.execution.holdMs / 1_000}s hold · {trial.execution.latencyMs}ms modeled latency · {trial.execution.bookMaxAgeMs / 1_000}s book cutoff</p>}
    </div>
  );
}

function Evidence({ report, variants }: { report: LabReport; variants: ThesisVariant[] }) {
  const [kind, setKind] = useState<LabKind>(variants[0].draft.kind);
  const [index, setIndex] = useState(() => Math.max(0, report.windows.findIndex(window => window.comparable)));
  const active = report.windows[index];
  const decision = active?.decisions.find(row => row.kind === kind);
  const name = variants.find(variant => variant.draft.kind === kind)?.name;
  const residual = decision ? remainingLabExposure(decision) : 0;

  return (
    <div className="thesis-result">
      <div className="lab-meta"><strong>{report.comparableWindows} of {report.windows.length} windows comparable</strong><span>1s book cutoff · Phoenix SOL-PERP</span></div>
      <p className="thesis-note">P&amp;L and trade counts use comparable windows. P&amp;L includes modeled taker fees and excludes funding.</p>
      <div className="thesis-series">
        {report.series.map(series => {
          const { draft } = series;
          const fills = summarizeLabExecution(report, draft.kind);
          const ratio = fills.requestedSol > 0 ? fills.filledSol / fills.requestedSol : null;
          return <button type="button" className="thesis-choice" key={draft.kind} aria-pressed={kind === draft.kind}
            onClick={() => setKind(draft.kind)} style={{ borderLeftColor: labColors[draft.kind] }}>
            <strong>{variants.find(variant => variant.draft.kind === draft.kind)?.name}</strong>
            <span>{series.netPnlUsd === null ? 'No paired P&L' : usd.format(series.netPnlUsd)}</span>
            {report.comparableWindows > 0 && <small>{series.closed} closed · {series.flat} stayed flat{series.drawdownUsd === null ? '' : ` · ${usd.format(series.drawdownUsd)} realized drawdown`}</small>}
            <span className="thesis-fill-metric">{ratio === null ? 'No priced entries' : `${fillPercent(ratio)} of entry size filled`}</span>
            {ratio !== null && <small>{qty.format(fills.filledSol)} / {qty.format(fills.requestedSol)} SOL{ratio < 1 && ` · ${fillPercent(1 - ratio)} unfilled at the price cap`}</small>}
            {ratio !== null && <small>{fills.partialEntries} partial {fills.partialEntries === 1 ? 'entry' : 'entries'} · {fills.noLiquidityEntries} zero fills</small>}
            {fills.filledSol > 0 && <small className={fills.residualWindows ? 'thesis-exposure' : undefined}>Peak leftover exposure · {qty.format(fills.maxResidualSol)} SOL{fills.residualWindows > 0 ? ` · ${fills.residualWindows} ${fills.residualWindows === 1 ? 'window' : 'windows'}` : ''}</small>}
          </button>;
        })}
      </div>
      <p className="thesis-note">Fill rates use all entries with fresh book evidence, including windows outside paired P&amp;L. Leftover exposure measures the simulated position still open after its scheduled exit.</p>
      {report.comparableWindows > 0 && <StrategyLabChart report={report} selected={kind} index={index} onIndex={setIndex} />}
      {active && decision && <>
        <label className="thesis-field">Inspect window
          <select value={index} onChange={event => setIndex(Number(event.target.value))}>
            {report.windows.map((window, point) => <option key={window.startAt} value={point}>Window {point + 1} · {localTime(window.startAt)} · {window.comparable ? 'Comparable' : 'Outside paired P&L'}</option>)}
          </select>
        </label>
        <div className="thesis-window">
          <strong>{name} · {decision.result === 'flat' ? 'Skipped entry' : decision.result === 'closed' ? 'Position closed' : 'Unscored'}</strong>
          <p>{decision.reason}</p>
          {(['entry', 'exit'] as const).map(side => {
            const fill = decision[side];
            if (!fill) return null;
            const unfilled = fill.requestedSol - fill.filledSol;
            return <div className="thesis-order-fill" key={side}>
              <strong>{side === 'entry' ? 'Entry' : 'Exit'} · {fillPercent(fill.filledSol / fill.requestedSol)} filled</strong>
              <p>{qty.format(fill.filledSol)} / {qty.format(fill.requestedSol)} SOL{unfilled > 0 && ` · ${qty.format(unfilled)} SOL (${fillPercent(unfilled / fill.requestedSol)}) unfilled within the price cap`}</p>
              <p>{usd.format(fill.notionalUsd)} executed · {usd.format(fill.feeUsd)} fee · {fill.bookAgeMs}ms book age · slot {fill.slot}</p>
            </div>;
          })}
          {decision.entry && decision.entry.filledSol > 0 && <p className={residual > 0 ? 'thesis-exposure' : undefined}><strong>Leftover exposure · {qty.format(residual)} SOL</strong></p>}
        </div>
      </>}
      <details className="evidence strategy-evidence">
        <summary>Evidence and locked rules <span aria-hidden="true">+</span></summary>
        <div className="thesis-rules">
          {variants.map(variant => <p key={variant.draft.kind}><strong>{variant.name}</strong> · {describeLabRule(variant.draft)}</p>)}
          <p>CoinGecko perp context · {report.context.status === 'available' ? 'Shared snapshot captured' : 'Unavailable for this run'}</p>
          <p>Tape <code>{report.tapeId}</code></p>
          <p>Lock <code>{report.commitment}</code></p>
        </div>
      </details>
    </div>
  );
}

export default function ThesisPanel() {
  const [connection, setConnection] = useState<Connection>();
  const [thesis, setThesis] = useState<Thesis>();
  const [seen, setSeen] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [live, setLive] = useState(false);
  const [title, setTitle] = useState('');
  const [size, setSize] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [duration, setDuration] = useState(180);
  const [agent, setAgent] = useState<{ token: string; expiresAt: number }>();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(key);
      if (saved) {
        const value = JSON.parse(saved) as Connection;
        setConnection(value);
        setSeen(value.seen);
      }
    } catch {
      setError('Saved thesis access could not be read from this browser.');
    }
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!connection) return;
    const { id, token } = connection;
    const controller = new AbortController();
    const { signal } = controller;
    let version = 0;
    let retry: ReturnType<typeof setTimeout>;
    async function follow() {
      try {
        const current = await request<Thesis>(endpoint(id), token, undefined, signal);
        version = current.version;
        setThesis(value => !value || current.version >= value.version ? current : value);
        const response = await fetch(endpoint(id) + '/events', { headers: { Authorization: 'Bearer ' + token }, signal });
        if (!response.ok) throw new Error('Unable to open the thesis update stream.');
        setLive(true);
        await readEvents(response, async announced => {
          if (announced <= version) return;
          const next = await request<Thesis>(endpoint(id), token, undefined, signal);
          version = next.version;
          setThesis(value => !value || next.version >= value.version ? next : value);
        });
      } catch (cause) {
        if (!signal.aborted && !version) setError(cause instanceof Error ? cause.message : 'Thesis unavailable.');
      }
      if (!signal.aborted) {
        setLive(false);
        retry = setTimeout(() => void follow(), 1_000);
      }
    }
    void follow();
    return () => { controller.abort(); clearTimeout(retry); };
  }, [connection]);

  async function act(label: string, action: () => Promise<void>) {
    setBusy(label);
    setError('');
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'The request failed.'); }
    finally { setBusy(''); }
  }

  function markSeen() {
    if (!thesis || !connection) return;
    try {
      localStorage.setItem(key, JSON.stringify({ ...connection, seen: thesis.version }));
      setSeen(thesis.version);
    } catch {
      setError('This browser could not save your review position.');
    }
  }

  const connectCommand = agent && connection && typeof window !== 'undefined'
    ? 'claude mcp add-json v0cap ' + "'" + JSON.stringify({ type: 'stdio', command: 'node',
      args: ['services/api/src/thesis-mcp.ts'],
      env: { V0CAP_ORIGIN: window.location.origin, V0CAP_THESIS_ID: connection.id, V0CAP_AGENT_TOKEN: agent.token } }) + "'"
    : '';
  const unseen = thesis?.updates.filter(update => update.version > seen) ?? [];
  const trial = thesis?.trial;
  const last = trial?.report ? trial : thesis?.previousTrial;
  const differsFrom = (reference: ThesisTrial | undefined) => !!reference && JSON.stringify(reference.variants.map(({ name, draft }) => ({ name, draft }))) !== JSON.stringify(thesis?.variants);

  return (
    <section className="lab thesis-panel" id="saved-thesis" aria-labelledby="thesis-title">
      <header className="lab-header">
        <div><h2 id="thesis-title">{thesis?.title ?? 'Saved thesis'}</h2>
          <p>{thesis ? `SOL-PERP · ${usd.format(thesis.notionalUsd)} per entry` : 'Compare your strategies on one Phoenix tape. Come back to the evidence before putting capital behind a rule.'}</p></div>
        {connection && <span role="status">{live ? 'Receiving updates' : 'Connecting…'}</span>}
      </header>
      {error && <p role="alert" className="thesis-error">{error}</p>}
      {loaded && !connection && <form className="thesis-form" onSubmit={event => {
        event.preventDefault();
        void act('Saving…', async () => {
          const saved = await request<{ thesis: Thesis; token: string }>('/api/theses', undefined, { title, notionalUsd: Number(size) });
          const owner = { id: saved.thesis.id, token: saved.token, seen: 0 };
          setConnection(owner);
          setThesis(saved.thesis);
          localStorage.setItem(key, JSON.stringify(owner));
        });
      }}>
        <label className="thesis-field">Thesis<input value={title} onChange={event => setTitle(event.target.value)} placeholder="When does SOL momentum hold?" maxLength={120} required /></label>
        <label className="thesis-field">Order size (USD)<input type="number" value={size} onChange={event => setSize(event.target.value)} min="0.01" step="0.01" placeholder="Your size" required /></label>
        <button className="button primary" disabled={!!busy}>{busy || 'Save thesis'}</button>
      </form>}
      {thesis && connection && <>
        <div className="thesis-activity">
          <div className="lab-detail"><h3>Since your last review</h3>
            <button type="button" className="review-link" disabled={!unseen.length} onClick={markSeen}>Mark reviewed</button></div>
          {unseen.length > 0 ? <ul>{[...unseen].reverse().slice(0, 6).map(update => <li key={update.version}><span>{update.message}</span><time dateTime={new Date(update.at).toISOString()}>{localTime(update.at)}</time></li>)}</ul>
            : <p>No new activity.</p>}
          {unseen.length > 6 && <details><summary>{unseen.length - 6} earlier updates</summary><ul>{[...unseen].reverse().slice(6).map(update => <li key={update.version}>{update.message}</li>)}</ul></details>}
        </div>
        <div className="lab-detail">
          <h3>Review proposals <span className="thesis-number">{thesis.variants.length}/5</span></h3>
          <button type="button" className="review-link" disabled={!!busy} onClick={() => void act('Connecting…', async () => {
            const credentials = await request<NonNullable<typeof agent>>(endpoint(thesis.id) + '/agent', connection.token, {});
            setAgent(credentials);
            setCopied(false);
          })}>{agent ? 'Rotate agent key' : 'Connect Claude Code'}</button>
        </div>
        {agent && <div className="thesis-connect">
          <p>Run this command from the v0cap checkout. The key expires {localTime(agent.expiresAt)} and grants access to this thesis.</p>
          <button type="button" className="button" onClick={() => void act('Copying…', async () => {
            await navigator.clipboard.writeText(connectCommand);
            setCopied(true);
          })}>{copied ? 'Copied' : 'Copy connection command'}</button>
          <details><summary>Show command</summary><textarea aria-label="Claude Code connection command" value={connectCommand} readOnly /></details>
          <p>Try “Give me five distinct SOL-PERP strategies using the Phoenix evidence. Submit the rules for review and run a paired replay.”</p>
        </div>}
        {thesis.variants.length ? <div className="thesis-rules">
          {thesis.variants.map(({ name, draft }) => <div className="thesis-proposal" key={draft.kind}>
            <p><strong style={{ color: labColors[draft.kind] }}>{name}</strong><br />{describeLabRule(draft)}</p>
            <button type="button" className="review-link" aria-label={`Remove ${name}`} disabled={!!busy}
              onClick={() => void act('Removing proposal…', async () => {
                setThesis(await request(endpoint(thesis.id) + '/variants/' + draft.kind, connection.token, undefined, undefined, 'DELETE'));
              })}>Remove</button>
          </div>)}
        </div> : <p className="thesis-note">Connect your agent to propose rules, or load five starter rules here.</p>}
        <div className="lab-actions">
          {!thesis.variants.length && <button type="button" className="button" disabled={!!busy} onClick={() => void act('Loading rules…', async () => {
            let next: Thesis | undefined;
            for (const kind of starterLabKinds) {
              const rule = labSignals[kind];
              next = await request<Thesis>(endpoint(thesis.id) + '/variants', connection.token, { name: rule.name, rules_json: { kind, threshold: rule.threshold } });
            }
            if (next) setThesis(next);
          })}>Load starter rules</button>}
          <button type="button" className="button" disabled={!!busy || thesis.variants.length < 2} onClick={() => void act('Replaying…', async () => {
            await request(endpoint(thesis.id) + '/replay', connection.token, {});
            setThesis(await request(endpoint(thesis.id), connection.token));
          })}>Replay recorded tape</button>
          <label className="thesis-field thesis-duration">Capture duration<select value={duration} onChange={event => setDuration(Number(event.target.value))}>
            <option value={180}>3 minutes</option><option value={300}>5 minutes</option><option value={900}>15 minutes</option>
          </select></label>
          <button type="button" className="button primary" disabled={!!busy || thesis.variants.length < 2 || trial?.status === 'recording'}
            onClick={() => void act('Locking…', async () => {
              setThesis(await request(endpoint(thesis.id) + '/forward', connection.token, { durationSeconds: duration, reviewedVersion: thesis.version }));
            })}>Lock and start forward trial</button>
          {trial?.execution && <button type="button" className="button" disabled={!!busy || trial.status === 'recording'}
            onClick={() => void act('Starting repeat trial…', async () => {
              setThesis(await request(endpoint(thesis.id) + '/forward', connection.token,
                { durationSeconds: duration, reviewedVersion: thesis.version, repeatTrialId: trial.id }));
            })}>Repeat locked trial</button>}
          {busy && <span role="status">{busy}</span>}
        </div>
        <p className="thesis-note">The paired paper run uses long entries, a shared hold time and price cap, and the same 1s book cutoff for every variant.</p>
        {trial && <div className="thesis-progress">
          <div role="status">
            <strong>{trial.status === 'recording' ? 'Forward trial recording' : trial.status === 'complete' ? 'Forward trial complete' : 'Forward trial interrupted'}</strong>
            {trial.error && <p>{trial.error}</p>}
            {trial.status === 'recording' && <p>Capture scheduled until {localTime(trial.endsAt)}.</p>}
          </div>
          <LockedRules trial={trial} />
        </div>}
        <CapitalReadinessPanel endpoint={endpoint(thesis.id)} token={connection.token} version={thesis.version} changedRules={differsFrom(trial)} trialCommitment={trial?.commitment} />
        {last?.report && <>
          <h3 className="thesis-section-title">{last === trial ? 'Latest forward evidence' : 'Previous forward evidence'}</h3>
          {last !== trial && <LockedRules trial={last} />}
          {differsFrom(last) && <p className="thesis-note">Your current proposals differ from the versions in this report.</p>}
          <Evidence key={last.report.commitment} report={last.report} variants={last.variants} />
        </>}
        {thesis.replay && <details className="evidence strategy-evidence" open={!last?.report}>
          <summary>Recorded replay <span aria-hidden="true">+</span></summary>
          <Evidence key={thesis.replay.report.commitment} report={thesis.replay.report} variants={thesis.replay.variants} />
        </details>}
      </>}
    </section>
  );
}
