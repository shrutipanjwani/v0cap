'use client';

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { isArenaMarket, marketBase, decisionsDiverge, describeLabRule, labMetrics, labRulePayload, labSignals, labVariantRef, remainingLabExposure, starterLabKinds, summarizeLabExecution } from '@market-reps/arena-contract';
import type { ArenaInstrument, ArenaMarket, LabReport, PrivateRounds, SelectedSkip, SkipSelection, Thesis, ThesisTrial } from '@market-reps/arena-contract';
import CapitalReadinessPanel from './capital-readiness';
import ExecutionComparison from './execution-comparison';
import ForwardRoundSummary from './forward-round-summary';
import FundedRoundEvidence, { formatFundedExposure, fundedEntryFill, fundedPnl } from './funded-round-evidence';
import PaperCampaignPanel from './paper-campaign';
import ContinuousPaper from './continuous-paper';
import type { CampaignSetup } from './paper-campaign';
import MarketLotPreview from './market-lot-preview';
import ResearchStart, { MarketPicker } from './research-start';
import SavedPairedDecision from './saved-paired-decision';
import StrategyLabChart, { labSeriesColor } from './strategy-lab-chart';
import './research-start.css';
import { requestArena } from './arena-api';
import { connectionKey, rememberWorkspace } from './thesis-access';
import WalletAccess, { type Identity } from './wallet-access';

type Connection = { id: string; token: string; seen: number };
type PinnedSkip = { evidence: SelectedSkip; url: string; expiresAt: number };
type SkipControls = { roundId?: string; pinned?: SelectedSkip; busy: boolean; pin: (selection: SkipSelection) => void };
const activeMarketKey = 'v0cap.market.v1';
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const qty = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
const fillPercent = (fraction: number) => fraction > 0 && fraction < 0.001 ? '<0.1%' : fraction > 0.999 && fraction < 1 ? '>99.9%' : percent.format(fraction);
const metricAmount = (value: number, unit: 'bps' | '%' | 'USD') =>
  unit === 'USD' ? usd.format(value) : `${qty.format(value)}${unit === '%' ? '%' : ' bps'}`;
const localTime = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const endpoint = (id: string) => '/api/theses/' + encodeURIComponent(id);
const agentPrompt = 'Read my saved Phoenix thesis and the Phoenix metric catalog. Inspect coverage for metrics that could test my thesis. Propose a baseline and up to four distinct challengers, each with a named hypothesis and explicit rules. Run one paired replay at my saved size. Explain net modeled P&L, skips, entry fill rates, and leftover exposure in plain language. Leave the forward lock for me to review in Arena.';
const skipPrompt = 'Why did this entry skip? Use my selected Arena evidence.';

async function request<T>(path: string, token?: string, body?: unknown, signal?: AbortSignal, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  return requestArena<T>(path, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body), signal,
  });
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
      {trial.variants.map(({ name, draft, hypothesis, ruleFingerprint, rulePayload }) => (
        <details className="thesis-lock" key={labVariantRef(draft)}>
          <summary>
            <strong>{name}</strong>
            <span className="thesis-lock-meta"><span className="thesis-lock-badge">Locked</span><time dateTime={dateTime}>{lockedAt}</time>
              {ruleFingerprint && <code title={ruleFingerprint}>{shortHash(ruleFingerprint)}</code>}</span>
          </summary>
          {hypothesis && <p>{hypothesis}</p>}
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

function SkipConditions({ evidence }: { evidence: NonNullable<SelectedSkip['conditionEvidence']> }) {
  return <ul aria-label="Observed entry conditions" title={localTime(evidence.observedAt)}>
    {evidence.conditions.map(({ metric, lookbackMs, operator, threshold, observed, passed }) => {
      const { name, unit } = labMetrics[metric];
      return <li key={metric + ':' + lookbackMs + ':' + operator}>
        {name}{lookbackMs && ` (${lookbackMs / 1_000}s)`} · {metricAmount(observed, unit)} · {passed ? 'Met' : 'Missed'} {operator === 'gte' ? '≥' : '≤'} {metricAmount(threshold, unit)}
      </li>;
    })}
  </ul>;
}

function SkipReceipt({ evidence }: { evidence: SelectedSkip }) {
  return <section className="thesis-window" id="selected-skip" aria-labelledby="selected-skip-title">
    <h3 id="selected-skip-title">{evidence.variant.name} · Skipped entry</h3>
    <p>{localTime(evidence.window.startAt)} · {evidence.market} · {evidence.window.observations} shared observations</p>
    <p>{evidence.reason}</p>
    {evidence.conditionEvidence && <SkipConditions evidence={evidence.conditionEvidence} />}
    <p>{evidence.variant.rule}</p>
    <details><summary>Replay evidence</summary>
      <p>Tape <code>{evidence.tapeId}</code></p>
      <p>Commitment <code>{evidence.commitment}</code></p>
      {evidence.variant.ruleFingerprint && <p>Rule fingerprint <code>{evidence.variant.ruleFingerprint}</code></p>}
    </details>
  </section>;
}

function Evidence({ report, variants, skip, comparison }: { report: LabReport; variants: ThesisTrial['variants']; skip: SkipControls;
  comparison: { endpoint: string; token: string; notionalUsd: number; action?: ReactNode } }) {
  const [selected, setSelected] = useState(() => labVariantRef(variants[0].draft));
  const [index, setIndex] = useState(() => {
    const residual = skip.roundId ? report.windows.findIndex(({ decisions }) => decisions.some(decision => remainingLabExposure(decision) > 0)) : -1;
    if (residual >= 0) return residual;
    const first = report.windows.findIndex(({ decisions }) => decisions.length >= 2 && decisionsDiverge(decisions[0], decisions[1]));
    return first >= 0 ? first : Math.max(0, report.windows.findIndex(window => window.comparable));
  });
  const [inspectDecision, setInspectDecision] = useState(false);
  const active = report.windows[index];
  const decision = active?.decisions.find(row => labVariantRef(row) === selected);
  const selectedVariant = variants.find(variant => labVariantRef(variant.draft) === selected);
  const residual = decision ? remainingLabExposure(decision) : 0;
  const independent = report.protocol === 'strategy-lab-replay-v2';
  const showSeries = independent ? report.series.some(series => series.netPnlUsd !== null) : report.comparableWindows > 0;

  const allClosed = report.series.length > 0 && report.series.every(series => series.closed > 0 && series.netPnlUsd !== null);
  const headline = allClosed && report.series.every(series => series.netPnlUsd! < 0) ? 'Every strategy lost money on closed trades.'
    : report.series.every(series => series.closed === 0) ? 'No strategy closed a trade in this replay.' : 'Realized paper results';

  return (
    <div className="thesis-result">
      <div className="lab-meta"><strong>{headline}</strong><span>1s book cutoff · Phoenix {report.market}</span></div>
      <p className="thesis-note">{report.comparableWindows} of {report.windows.length} windows comparable · After taker fees, before funding.</p>
      <div className="thesis-series">
        {report.series.map((series, position) => {
          const { draft } = series;
          const reference = labVariantRef(draft);
          const fills = summarizeLabExecution(report, reference);
          const ratio = fills.requestedSol > 0 ? fills.filledSol / fills.requestedSol : null;
          return <button type="button" className="thesis-choice" key={reference} aria-pressed={selected === reference}
            onClick={() => setSelected(reference)} style={{ borderLeftColor: labSeriesColor(report, position) }}>
            <strong>{variants.find(variant => labVariantRef(variant.draft) === reference)?.name}</strong>
            <span>{series.netPnlUsd === null ? independent ? 'No scored P&L' : 'No paired P&L' : series.closed === 0 ? 'No closed trades' : usd.format(series.netPnlUsd)}</span>
            {series.netPnlUsd !== null && <small>{series.closed} closed · {series.flat} stayed flat{series.closed === 0 || series.drawdownUsd === null ? '' : ` · ${usd.format(series.drawdownUsd)} realized drawdown`}</small>}
            <span className="thesis-fill-metric">{ratio === null ? 'No priced entries' : `${fillPercent(ratio)} of entry size filled`}</span>
            {fills.maxResidualSol > 0 && <small className="thesis-exposure">Peak open after exit · {qty.format(fills.maxResidualSol)} {marketBase(report.market)}</small>}
          </button>;
        })}
      </div>

      {showSeries && <StrategyLabChart report={report} selected={selected} index={index} onIndex={setIndex} />}
      <details className="evidence strategy-evidence" onToggle={event => setInspectDecision(event.currentTarget.open)}>
        <summary>Inspect this decision</summary>
        {inspectDecision && <SavedPairedDecision report={report} variants={variants} roundId={skip.roundId} index={index} selectWindow={setIndex} endpoint={comparison.endpoint} token={comparison.token} notionalUsd={comparison.notionalUsd} />}
      </details>
      {comparison.action && <div className="lab-actions">{comparison.action}</div>}
      {active && decision && <details className="evidence strategy-evidence">
        <summary>Inspect {selectedVariant?.name} and ask your agent <span aria-hidden="true">+</span></summary>
        <div className="thesis-window">
          <strong>{selectedVariant?.name} · {decision.result === 'flat' ? 'Skipped entry' : decision.result === 'closed' ? 'Position closed' : 'Unscored'}</strong>
          <p>{decision.reason}</p>
          {decision.conditionEvidence && <SkipConditions evidence={decision.conditionEvidence} />}
          {decision.result === 'flat' && <button className="button" type="button" disabled={skip.busy}
            onClick={() => skip.pin({ commitment: report.commitment, windowStartAt: active.startAt, variantRef: selected,
              ...(skip.roundId && { roundId: skip.roundId }) })}>
            {skip.pinned?.commitment === report.commitment && skip.pinned.window.startAt === active.startAt &&
              skip.pinned.variant.reference === selected ? 'Selected for agent' : 'Ask why'}
          </button>}
          {(['entry', 'exit'] as const).map(side => {
            const fill = decision[side];
            if (!fill) return null;
            const unfilled = fill.requestedSol - fill.filledSol;
            return <div className="thesis-order-fill" key={side}>
              <strong>{side === 'entry' ? 'Entry' : 'Exit'} · {fillPercent(fill.filledSol / fill.requestedSol)} filled</strong>
              <p>{qty.format(fill.filledSol)} / {qty.format(fill.requestedSol)} {marketBase(report.market)}{unfilled > 0 && ` · ${qty.format(unfilled)} ${marketBase(report.market)} (${fillPercent(unfilled / fill.requestedSol)}) unfilled within the price cap`}</p>
              <p>{usd.format(fill.notionalUsd)} executed · {usd.format(fill.feeUsd)} fee · {fill.bookAgeMs}ms book age · slot {fill.slot}</p>
            </div>;
          })}
          {decision.entry && decision.entry.filledSol > 0 && <p className={residual > 0 ? 'thesis-exposure' : undefined}><strong>Leftover exposure · {qty.format(residual)} {marketBase(report.market)}</strong></p>}
        </div>
      </details>}
      <details className="evidence strategy-evidence">
        <summary>Evidence and locked rules <span aria-hidden="true">+</span></summary>
        <div className="thesis-rules">
          {variants.map(variant => <p key={labVariantRef(variant.draft)}><strong>{variant.name}</strong> · {describeLabRule(variant.draft)}
            {variant.ruleFingerprint && <><br />SHA-256 <code>{variant.ruleFingerprint}</code></>}</p>)}
          <p>CoinGecko perp context · {report.context.status === 'available' ? 'Shared snapshot captured' : 'Unavailable for this run'}</p>
          <p>Tape <code>{report.tapeId}</code></p>
          <p>Lock <code>{report.commitment}</code></p>
        </div>
      </details>
    </div>
  );
}

function RoundChanges({ round, baseline, reviewedId, ledger, baselineLedger }: {
  round: NonNullable<PrivateRounds['round']>; baseline: NonNullable<PrivateRounds['baseline']>; reviewedId?: string;
  ledger: NonNullable<PrivateRounds['ledger'] | PrivateRounds['funded']>;
  baselineLedger: NonNullable<PrivateRounds['ledger'] | PrivateRounds['funded']>;
}) {
  const sameExecution = JSON.stringify(round.execution) === JSON.stringify(baseline.execution);
  const removed = baseline.variants.filter(prior => !round.variants.some(variant => labVariantRef(variant.draft) === labVariantRef(prior.draft)));
  const sameFundingStage = ledger.protocol === baselineLedger.protocol;
  const funded = ledger.protocol === 'v0cap-funded-round-v2';
  return <div className="round-changes">
    <h4>What changed</h4>
    <p>{baseline.id === reviewedId ? 'Compared with your last reviewed round' : 'Compared with the previous round'} · {localTime(baseline.lockedAt)}</p>
    <p>Recorded tape windows · {baseline.report.windows.length} → {round.report.windows.length}</p>
    {!sameFundingStage && <p>Reconcile funding on {funded ? 'the earlier round' : 'this round'} to compare after-cost results.</p>}
    {!sameExecution && <p>Execution settings changed. Order size went from {usd.format(baseline.execution.notionalUsd)} to {usd.format(round.execution.notionalUsd)}.</p>}
    <ul>
      {round.variants.map(variant => {
        const reference = labVariantRef(variant.draft);
        const prior = baseline.variants.find(item => labVariantRef(item.draft) === reference);
        const earlier = baselineLedger.variants.find(item => item.ruleFingerprint === variant.ruleFingerprint);
        const later = ledger.variants.find(item => item.ruleFingerprint === variant.ruleFingerprint);
        return <li key={reference}>
          <strong>{variant.name}</strong>
          {!prior ? <span>Added in this round.</span> : prior.ruleFingerprint !== variant.ruleFingerprint
            ? <span>Rule revised. {describeLabRule(prior.draft)} → {describeLabRule(variant.draft)}</span>
            : sameExecution && earlier && later && <>
              {sameFundingStage && <span>Realized after fees{funded && ' and funding'} {fundedPnl(baselineLedger, earlier)} → {fundedPnl(ledger, later)}</span>}
              <span>Entry filled {fundedEntryFill(earlier)} → {fundedEntryFill(later)}</span>
              <span>Entry signals skipped by execution limits {earlier.windows.reduce((sum, window) => sum + window.skippedEntrySignals, 0)} → {later.windows.reduce((sum, window) => sum + window.skippedEntrySignals, 0)}</span>
              <span>Ending exposure {formatFundedExposure(baselineLedger, earlier.endingPositionBaseLots)} → {formatFundedExposure(ledger, later.endingPositionBaseLots)}</span>
              <span>Incomplete exits {earlier.failedExits} → {later.failedExits}</span>
            </>}
          {prior && prior.name !== variant.name && <span>Previously named {prior.name}.</span>}
        </li>;
      })}
      {removed.map(variant => <li key={labVariantRef(variant.draft)}><strong>{variant.name}</strong><span>Removed in this round.</span></li>)}
    </ul>
  </div>;
}

export default function ThesisPanel() {
  const [market, setMarket] = useState<ArenaMarket>('SOL-PERP');
  const [catalog, setCatalog] = useState<{ markets: ArenaInstrument[]; stale: boolean }>();
  const [workspaceError, setWorkspaceError] = useState('');
  const [accountGate, setAccountGate] = useState<'signin' | 'unavailable'>();
  const [catalogError, setCatalogError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setCatalogError('');
    request<NonNullable<typeof catalog>>('/api/phoenix/markets', undefined, undefined, controller.signal)
      .then(setCatalog).catch(cause => { if (!controller.signal.aborted) setCatalogError(cause.message); });
    return () => controller.abort();
  }, [attempt]);
  const instruments = catalog?.markets ?? [];
  const instrument = instruments.find(item => item.market === market);
  const catalogStatus = (catalogError || catalog?.stale) && <p role="status">{catalogError || 'Phoenix catalog unavailable. Showing cached instruments.'} <button type="button" onClick={() => setAttempt(n => n + 1)}>Retry</button></p>;
  const [connection, setConnection] = useState<Connection>();
  const [thesis, setThesis] = useState<Thesis>();
  const [seen, setSeen] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [view, setView] = useState<'results' | 'rules' | 'capital'>();
  const [duration, setDuration] = useState(180);
  const [agent, setAgent] = useState<{ token: string; expiresAt: number }>();
  const [paperWorkspace, setPaperWorkspace] = useState<string>();
  const [agentFirst, setAgentFirst] = useState(false);
  const [agentClient, setAgentClient] = useState<'claude' | 'codex'>('claude');
  const [pinnedSkip, setPinnedSkip] = useState<PinnedSkip>();
  const [linkedSkip, setLinkedSkip] = useState<SelectedSkip>();
  const [linkedSkipStatus, setLinkedSkipStatus] = useState('');
  const [copied, setCopied] = useState<'command' | 'prompt' | 'question'>();
  const [rounds, setRounds] = useState<PrivateRounds>();
  const [selectedRound, setSelectedRound] = useState('');
  const [roundError, setRoundError] = useState('');
  const [fundingWait, setFundingWait] = useState<{ roundId: string; at: number }>();
  const [executionRound, setExecutionRound] = useState<string>();

  useEffect(() => {
    try {
      const query = new URL(window.location.href).searchParams;
      if (query.get('start') === 'agent') { setAgentFirst(true); setView('rules'); }
      const selected = query.has('skip') || query.has('market') ? query.get('market') : localStorage.getItem(activeMarketKey);
      const active = isArenaMarket(selected) ? selected : 'SOL-PERP';
      setMarket(active);
      const deviceId=query.get('deviceThesis');
      const saved = deviceId && /^[a-f0-9-]{36}$/.test(deviceId) ? localStorage.getItem('v0cap.saved.'+deviceId) : localStorage.getItem(connectionKey(active));
      const accountId=query.get('accountThesis');
      if (accountId && /^[a-f0-9-]{36}$/.test(accountId)) {
        setConnection({id:accountId,token:'wallet-session',seen:0});
      } else if (saved && query.get('new')!=='1') {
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
    if (!loaded) return;
    const id = new URL(window.location.href).searchParams.get('skip');
    if (!id || !/^[a-f0-9]{64}$/.test(id)) return;
    if (!connection) {
      setLinkedSkipStatus('Open this evidence link in the browser where you saved the thesis.');
      return;
    }
    const controller = new AbortController();
    setLinkedSkipStatus('Loading saved evidence…');
    request<SelectedSkip>(endpoint(connection.id) + '/selected-evidence/' + id, connection.token, undefined, controller.signal)
      .then(value => {
        if (controller.signal.aborted) return;
        setLinkedSkip(value);
        setLinkedSkipStatus('');
      })
      .catch(cause => {
        if (!controller.signal.aborted) setLinkedSkipStatus(cause instanceof Error ? cause.message : 'This evidence is unavailable.');
      });
    return () => controller.abort();
  }, [connection, loaded]);

  useEffect(() => {
    if (!connection) return;
    const { id, token } = connection;
    const controller = new AbortController();
    const { signal } = controller;
    setWorkspaceError('');
    setAccountGate(undefined);
    const identityChanged = () => {
      controller.abort();
      setThesis(undefined);
      setRounds(undefined);
      setPinnedSkip(undefined);
      setLinkedSkip(undefined);
      setAttempt(value => value + 1);
    };
    if (token === 'wallet-session') window.addEventListener('v0cap-identity', identityChanged);
    let version = 0;
    let retry: ReturnType<typeof setTimeout>;
    async function follow() {
      try {
        const current = await request<Thesis>(endpoint(id), token, undefined, signal);
        if (signal.aborted) return;
        if (!version) {
          void request<PinnedSkip>(endpoint(id) + '/selected-evidence', token, undefined, signal)
            .then(value => { if (!signal.aborted) setPinnedSkip(value); }).catch(() => {});
        }
        setWorkspaceError('');
        version = current.version;
        setThesis(value => !value || current.version >= value.version ? current : value);
        const response = await fetch(endpoint(id) + '/events', { headers: { Authorization: 'Bearer ' + token }, signal });
        if (!response.ok) throw Object.assign(new Error('Unable to open the thesis update stream.'), { status: response.status });
        setLive(true);
        await readEvents(response, async announced => {
          if (announced <= version) return;
          const next = await request<Thesis>(endpoint(id), token, undefined, signal);
          version = next.version;
          setThesis(value => !value || next.version >= value.version ? next : value);
        });
      } catch (cause) {
        if (!signal.aborted && token === 'wallet-session' && cause instanceof Error && 'status' in cause && cause.status === 401) {
          setThesis(undefined);
          setRounds(undefined);
          setLive(false);
          try {
            const identity = await requestArena<Identity>('/api/identity', { signal });
            if (!signal.aborted) setAccountGate(identity.signedIn ? 'unavailable' : 'signin');
          } catch {
            if (!signal.aborted) setWorkspaceError('Could not check your account. Try again.');
          }
          return;
        }
        if (!signal.aborted && !version) setWorkspaceError(cause instanceof Error ? cause.message : 'Thesis unavailable.');
      }
      if (!signal.aborted) {
        setLive(false);
        retry = setTimeout(() => void follow(), 1_000);
      }
    }
    void follow();
    return () => {
      controller.abort();
      clearTimeout(retry);
      window.removeEventListener('v0cap-identity', identityChanged);
    };
  }, [connection, attempt]);

  const thesisVersion = thesis?.version;
  useEffect(() => {
    if (!connection || thesisVersion === undefined) return;
    const controller = new AbortController();
    const query = selectedRound ? '?round=' + encodeURIComponent(selectedRound) : '';
    request<PrivateRounds>(endpoint(connection.id) + '/rounds' + query, connection.token, undefined, controller.signal)
      .then(value => {
        if (controller.signal.aborted) return;
        setRounds(value);
        setRoundError('');
      })
      .catch(cause => {
        if (!controller.signal.aborted) setRoundError(cause instanceof Error ? cause.message : 'Private rounds could not load.');
      });
    return () => controller.abort();
  }, [connection, selectedRound, thesisVersion, live]);

  useEffect(() => {
    if (!agent) return;
    const expires = setTimeout(() => { setAgent(undefined); setCopied(undefined); setPinnedSkip(undefined); }, Math.max(0, agent.expiresAt - Date.now()));
    return () => clearTimeout(expires);
  }, [agent]);

  useEffect(() => {
    if (!pinnedSkip) return;
    const timer = setTimeout(() => setPinnedSkip(undefined), Math.max(0, pinnedSkip.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [pinnedSkip]);

  async function act(label: string, action: () => Promise<void>) {
    setBusy(label);
    setError('');
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'The request failed.'); }
    finally { setBusy(''); }
  }

  function changeMarket(next: ArenaMarket) {
    if (next === market) return;
    try {
      localStorage.setItem(activeMarketKey, next);
      if (connection || localStorage.getItem(connectionKey(next))) window.location.assign('/terminal?view=workspace&market='+encodeURIComponent(next));
      else {
        window.history.replaceState(null, '', window.location.pathname + '?view=workspace&market=' + encodeURIComponent(next));
        setMarket(next);
      }
    } catch {
      setError('This browser could not save your market selection.');
    }
  }

  function startResearch(title: string, notionalUsd: number, starterId?: string) {
    void act(!starterId ? 'Opening workspace…' : instrument?.sharedReplay ? 'Running replay…' : 'Locking paper round…', async () => {
      const { thesis: created, token } = await request<{ thesis: Thesis; token: string }>('/api/theses', undefined,
        { title, notionalUsd, starterId, market });
      const owner = { id: created.id, token, seen: created.version };
      setConnection(owner);
      setThesis(created);
      setSeen(owner.seen);
      const previous=localStorage.getItem(connectionKey(market));
      if(previous){const item=JSON.parse(previous) as Connection;if(!localStorage.getItem('v0cap.saved.'+item.id))rememberWorkspace({...item,title:market+' workspace',market});}
      rememberWorkspace({...owner,title:created.title,market});
      window.history.replaceState(null,'',window.location.pathname+'?view=workspace&market='+encodeURIComponent(market)+'&'+(token==='wallet-session'?'accountThesis':'deviceThesis')+'='+created.id);
      localStorage.setItem(connectionKey(market), JSON.stringify(owner));
      if (starterId) {
        if (instrument?.sharedReplay) await request(endpoint(created.id) + '/replay', token, {});
        else await request(endpoint(created.id) + '/forward', token, { durationSeconds: 180, reviewedVersion: created.version });
        const updated = await request<Thesis>(endpoint(created.id), token);
        setThesis(current => current && current.version > updated.version ? current : updated);
      }
    });
  }

  function markSeen() {
    if (!thesis || !connection) return;
    try {
      localStorage.setItem(connectionKey(market), JSON.stringify({ ...connection, seen: thesis.version }));
      setSeen(thesis.version);
    } catch {
      setError('This browser could not save your review position.');
    }
  }

  const mcpUrl = connection && typeof window !== 'undefined' ? new URL(endpoint(connection.id) + '/mcp', window.location.origin).href : '';
  const connectCommand = agent && mcpUrl ? agentClient === 'claude'
    ? "(claude mcp remove v0cap --scope local >/dev/null 2>&1 || true) && claude mcp add --transport http --scope local v0cap '" +
      mcpUrl + "' --header 'Authorization: Bearer " + agent.token + "'"
    : `V0CAP_AGENT_TOKEN='${agent.token}' codex -c 'mcp_servers.v0cap={url="${mcpUrl}", bearer_token_env_var="V0CAP_AGENT_TOKEN"}'` : '';
  const skipControls: SkipControls = { busy: !!busy, pinned: pinnedSkip?.evidence, pin: selection => {
    if (!connection) return;
    void act('Selecting evidence…', async () => {
      const pinned = await request<PinnedSkip>(endpoint(connection.id) + '/selected-evidence', connection.token, selection);
      setPinnedSkip(pinned);
      setCopied(undefined);
    });
  } };
  const unseen = thesis?.updates.filter(update => update.version > seen) ?? [];
  const trial = thesis?.trial;
  const round = rounds?.round;
  const ledger = rounds?.funded ?? rounds?.ledger;
  const baselineLedger = rounds?.baselineFunded ?? rounds?.baselineLedger;
  const showingLatestRound = round?.id === rounds?.latestId;
  const differsFrom = (reference: ThesisTrial | undefined) => !!reference &&
    JSON.stringify(reference.variants.map(({ draft }) => [labVariantRef(draft), labRulePayload(draft, thesis?.market)])) !==
    JSON.stringify(thesis?.variants.map(({ draft }) => [labVariantRef(draft), labRulePayload(draft, thesis?.market)]));

  if (accountGate) return <section className="workspace-access" aria-labelledby="workspace-access-title">
    <h1 id="workspace-access-title">{accountGate === 'signin' ? 'Sign in to open this workspace' : 'Workspace unavailable for this account'}</h1>
    <p>{accountGate === 'signin' ? 'Use the wallet or X account you connected to v0cap.' : 'Open Account to see the workspaces you can access.'}</p>
    <WalletAccess />
  </section>;
  if (!connection || !thesis) return <section className="research-start" id="saved-thesis" aria-label="Strategy research">
    {error && <p role="alert" className="research-error">{error}</p>}
    {linkedSkipStatus && <p role="status">{linkedSkipStatus}</p>}
    {workspaceError && <p role="alert" className="research-error">{workspaceError} <button type="button" onClick={() => setAttempt(n => n + 1)}>Retry</button></p>}
    {(!workspaceError || workspaceError !== catalogError) && catalogStatus}
    {loaded && !connection ? <ResearchStart key={market} agentFirst={agentFirst} instruments={instruments} busy={busy} start={startResearch} market={market} changeMarket={changeMarket} /> : !workspaceError && <p role="status">Loading your workspace…</p>}
  </section>;

  const thesisEndpoint = endpoint(thesis.id);
  const campaignActive = thesis.campaign?.status === 'active';
  const hasResults = !!(thesis.replay || trial || round);
  const activeView = hasResults ? view ?? 'results' : 'rules';
  const updateCampaign = (setup: CampaignSetup | { campaignId: string }) => {
    const stopping = 'campaignId' in setup;
    void act(stopping ? 'Stopping campaign…' : 'Locking campaign…', async () => {
      const updated = await request<Thesis>(thesisEndpoint + '/campaign' + (stopping ? '/stop' : ''), connection.token,
        { ...setup, reviewedVersion: thesis.version });
      setThesis(current => current && current.version > updated.version ? current : updated);
    });
  };
  const startForward = (source: { repeatTrialId?: string; reviewedReplayCommitment?: string } = {}) =>
    void act('Locking…', async () => {
      const updated = await request<Thesis>(thesisEndpoint + '/forward', connection.token,
        { durationSeconds: duration, reviewedVersion: thesis.version, ...source });
      setView('results');
      setThesis(current => current && current.version > updated.version ? current : updated);
    });
  const replayMatches = thesis.replay && JSON.stringify(thesis.replay.variants) === JSON.stringify(thesis.variants);
  const lockAction = (source: { repeatTrialId?: string; reviewedReplayCommitment?: string }, matching: boolean, count: number) => <>
    <button type="button" className="button primary" disabled={!matching || !!busy || trial?.status === 'recording' || campaignActive}
      onClick={() => startForward(source)}>Lock next trial</button>
    <span className="pair-note">{campaignActive ? 'A paper campaign is active.' : trial?.status === 'recording' ? 'A trial is recording.' : !matching ?
      'Replay the current rules to lock from this view.' : `Freeze all ${count} rules and record ${duration / 60} minutes of fresh market data.`}</span>
  </>;
  const comparison = { endpoint: thesisEndpoint, token: connection.token, notionalUsd: thesis.notionalUsd };

  return (
    <section className="lab thesis-panel" id="saved-thesis" aria-labelledby="thesis-title">
      <header className="lab-header">
        <div><h2 id="thesis-title">{thesis.title}</h2>
          <p>{thesis.market ?? 'SOL-PERP'} · {usd.format(thesis.notionalUsd)} per paper entry</p></div>
        <div className="thesis-market-switch"><MarketPicker instruments={instruments} market={market} changeMarket={changeMarket} disabled={!!busy} />
          <span role="status">{campaignActive ? 'Campaign active' : live ? 'Paper workspace' : 'Connecting…'}</span></div>
      </header>
      {hasResults && <nav className="workspace-views" aria-label="Thesis views">
        <button type="button" aria-pressed={activeView === 'results'} onClick={() => setView('results')}>Results</button>
        <button type="button" aria-pressed={activeView === 'rules'} onClick={() => setView('rules')}>Strategy rules</button>
        {trial && <button type="button" aria-pressed={activeView === 'capital'} onClick={() => setView('capital')}>Capital readiness</button>}
      </nav>}
      {catalogStatus}
      {error && <p role="alert" className="thesis-error">{error}</p>}
      {linkedSkipStatus && <p role="status">{linkedSkipStatus}</p>}
      {linkedSkip && <SkipReceipt evidence={linkedSkip} />}
      <>
        {pinnedSkip && <aside className="thesis-window" aria-label="Selected agent evidence">
          <p role="status"><strong>{pinnedSkip.evidence.variant.name} · Ready in your connected agent</strong></p>
          <p>{localTime(pinnedSkip.evidence.window.startAt)} · {skipPrompt}</p>
          <div className="lab-actions">
            <button type="button" className="button" onClick={() => void act('Copying…', async () => {
              await navigator.clipboard.writeText(skipPrompt);
              setCopied('question');
            })}>{copied === 'question' ? 'Question copied' : 'Copy question'}</button>
            <a href={pinnedSkip.url}>Open evidence</a>
            <button type="button" className="review-link" disabled={!!busy} onClick={() => void act('Clearing selection…', async () => {
              await request(endpoint(connection.id) + '/selected-evidence/' + pinnedSkip.evidence.id, connection.token, undefined, undefined, 'DELETE');
              setPinnedSkip(undefined);
            })}>Clear agent context</button>
          </div>
        </aside>}
        {(activeView === 'rules' || activeView === 'results') && <ContinuousPaper key={thesis.id} endpoint={thesisEndpoint} workspaceId={thesis.id} onPaperWorkspace={setPaperWorkspace} token={connection.token}
          version={thesis.version} rules={thesis.variants.map(v=>v.name)} size={thesis.notionalUsd} market={thesis.market ?? 'SOL-PERP'} />}
        {activeView === 'results' && (trial || round || roundError) && <section className="thesis-progress private-rounds" aria-labelledby="private-rounds-title">
          <div className="capital-header">
            <div><h3 id="private-rounds-title">Forward paper round</h3>
              {round && <p>{usd.format(round.execution.notionalUsd)} per entry · {round.variants.length} locked variants · One Phoenix tape · 1s book cutoff</p>}</div>
            {round && showingLatestRound && <button type="button" className="review-link" disabled={!!busy || round.id === rounds.reviewedId}
              onClick={() => void act('Marking round reviewed…', async () => {
                const review = await request<{ reviewedId: string }>(endpoint(thesis.id) + '/rounds/review', connection.token, { roundId: round.id });
                setRounds(value => value && { ...value, reviewedId: review.reviewedId });
              })}>{round.id === rounds.reviewedId ? 'Round reviewed' : 'Mark round reviewed'}</button>}
          </div>
          {roundError && <p role="alert">{roundError}</p>}
          {!round && !roundError && trial?.status !== 'recording' && <p>{rounds ? 'No completed forward round yet.' : 'Loading forward evidence…'}</p>}
          {!!rounds?.history.length && <label className="thesis-field round-picker">Round evidence
              <select value={selectedRound === rounds.latestId ? '' : selectedRound} onChange={event => setSelectedRound(event.target.value)}>
              <option value="">Latest round · {localTime(rounds.history[0].lockedAt)}</option>
              {rounds.history.slice(1).map(item => <option key={item.id} value={item.id}>{localTime(item.lockedAt)} · {item.comparableWindows} comparable windows</option>)}
            </select></label>}
          {trial?.status === 'recording' && <p role="status">{trial.exitCoverage && trial.execution
            ? <>Entries close at {localTime(trial.endsAt)}. Book capture runs through {localTime(trial.endsAt + trial.execution.holdMs + 2 * trial.execution.latencyMs)}.</>
            : <>A fresh round is recording until {localTime(trial.endsAt)}.</>}</p>}
          {round && round.id === (selectedRound || rounds.latestId) && <>
            {ledger ? <details className="evidence strategy-evidence"><summary>Compare replay and forward metrics</summary><ForwardRoundSummary round={round} ledger={ledger} replay={rounds.replayBaseline} notionalUsd={thesis.notionalUsd} /></details> :
              <p role="status">The run ledger could not be verified for this round.</p>}
            {round.report.market === 'SOL-PERP' && <details key={round.id} className="evidence strategy-evidence"
              onToggle={event => setExecutionRound(event.currentTarget.open ? round.id : undefined)}>
              <summary>Compare single order and sliced execution <span aria-hidden="true">+</span></summary>
              {executionRound === round.id && <ExecutionComparison token={connection.token}
                url={thesisEndpoint + '/rounds/' + encodeURIComponent(round.id) + '/execution-comparison?commitment=' + round.commitment} />}
            </details>}
            {rounds.baseline && ledger && baselineLedger && <details className="evidence strategy-evidence">
              <summary>Compare earlier forward rounds <span aria-hidden="true">+</span></summary>
              <RoundChanges round={round} baseline={rounds.baseline} reviewedId={rounds.reviewedId}
                ledger={ledger} baselineLedger={baselineLedger} />
            </details>}
            {differsFrom(round) && <p>Current proposals differ from the frozen rules in this round.</p>}
            {ledger && <FundedRoundEvidence key={rounds.ledger?.evidenceId ?? ledger.evidenceId} traceEndpoint={thesisEndpoint + '/rounds/' + round.id + '/decision-trace'} token={connection.token} evidence={ledger} report={round.report} variants={round.variants} />}
            {ledger && !rounds.funded && <>
              <p>Arena will reconcile Phoenix funding automatically once the settlement history is available. This round then counts toward Capital Readiness.</p>
              {fundingWait?.roundId === round.id && <p role="status">Earliest reconciliation · {localTime(fundingWait.at)}</p>}
              <button type="button" className="button" disabled={!!busy}
                onClick={() => void act('Reconciling funding…', async () => {
                  try {
                    await request(thesisEndpoint + '/rounds/funding', connection.token, { roundId: round.id });
                  } catch (cause) {
                    const retryAt = cause && typeof cause === 'object' && 'retryAt' in cause ? cause.retryAt : undefined;
                    if (typeof retryAt !== 'number' || !Number.isSafeInteger(retryAt)) throw cause;
                    setFundingWait({ roundId: round.id, at: retryAt });
                    return;
                  }
                  setThesis(await request(endpoint(thesis.id), connection.token));
                })}>{busy === 'Reconciling funding…' ? busy : 'Check funding now'}</button>
            </>}
            <details className="evidence strategy-evidence"><summary>Paired-window research evidence <span aria-hidden="true">+</span></summary>
              <p className="thesis-note">This comparison starts each window flat. The forward ledger above carries inventory across windows.</p>
              <Evidence key={round.commitment} report={round.report} variants={round.variants} skip={{ ...skipControls, roundId: round.id }}
                comparison={{ ...comparison, notionalUsd: round.execution.notionalUsd,
                  action: lockAction({ repeatTrialId: round.id }, round.id === trial?.id, round.variants.length) }} />
            </details>
          </>}
        </section>}
        {activeView === 'capital' && <MarketLotPreview key={market} market={market} />}
        {activeView === 'capital' && !!trial && <CapitalReadinessPanel endpoint={endpoint(thesis.id)} token={connection.token} version={thesis.version} live={live}
          changedRules={differsFrom(trial)} trialCommitment={trial.commitment} paperOnly={(thesis.market ?? 'SOL-PERP') !== 'SOL-PERP'} />}
        {activeView === 'results' && thesis.replay && <details className="evidence strategy-evidence" open={!trial}>
          <summary>Recorded replay <span aria-hidden="true">+</span></summary>
          <Evidence key={thesis.replay.report.commitment} report={thesis.replay.report} variants={thesis.replay.variants} skip={skipControls}
            comparison={{ ...comparison, action: lockAction({ reviewedReplayCommitment: thesis.replay.report.commitment }, !!replayMatches, thesis.replay.variants.length) }} />
        </details>}
        {activeView === 'results' && (thesis.replay || trial) && <details className="thesis-activity">
          <summary>Workspace activity{unseen.length ? ` · ${unseen.length} new` : ''}</summary>
          <div className="lab-detail"><h3>Thesis activity since your last review</h3>
            <button type="button" className="review-link" disabled={!unseen.length} onClick={markSeen}>Mark reviewed</button></div>
          {unseen.length > 0 ? <ul>{[...unseen].reverse().slice(0, 6).map(update => <li key={update.version}><span>{update.message}</span><time dateTime={new Date(update.at).toISOString()}>{localTime(update.at)}</time></li>)}</ul>
            : <p>No new activity.</p>}
          {unseen.length > 6 && <details><summary>{unseen.length - 6} earlier updates</summary><ul>{[...unseen].reverse().slice(6).map(update => <li key={update.version}>{update.message}</li>)}</ul></details>}
        </details>}
        {activeView === 'rules' && paperWorkspace !== thesis.id && connection.token !== 'wallet-session' && <details className="workspace-rule-tools"><summary>Strategy rules and agent connection</summary>
        <div className="lab-detail">
          <h3>{thesis.variants.length ? 'Strategy rules' : 'Draft rules with your agent'} {thesis.variants.length > 0 && <span className="thesis-number">{thesis.variants.length}/5</span>}</h3>
          <button type="button" className="review-link" disabled={!!busy} onClick={() => void act('Connecting…', async () => {
            if (window.location.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)) {
              throw new Error('Open Arena over HTTPS to connect an agent.');
            }
            const credentials = await request<NonNullable<typeof agent>>(endpoint(thesis.id) + '/agent', connection.token, {});
            setAgent(credentials);
            setPinnedSkip(undefined);
            setCopied(undefined);
          })}>{agent ? 'Rotate agent key' : 'Connect agent'}</button>
        </div>
        {agent && <div className="thesis-connect">
          <label className="thesis-field">Agent
            <select value={agentClient} onChange={event => { setAgentClient(event.target.value === 'codex' ? 'codex' : 'claude'); setCopied(undefined); }}>
              <option value="claude">Claude Code</option><option value="codex">Codex</option>
            </select>
          </label>
          <p>Run the command in your terminal. The key expires {localTime(agent.expiresAt)} and grants research, replay, and selected evidence access for this thesis.</p>
          <button type="button" className="button" onClick={() => void act('Copying…', async () => {
            await navigator.clipboard.writeText(connectCommand);
            setCopied('command');
          })}>{copied === 'command' ? 'Command copied' : 'Copy connection command'}</button>
          <button type="button" className="review-link" disabled={!!busy} onClick={() => void act('Revoking…', async () => {
            await request(endpoint(thesis.id) + '/agent', connection.token, undefined, undefined, 'DELETE');
            setAgent(undefined);
            setPinnedSkip(undefined);
            setCopied(undefined);
          })}>Revoke agent key</button>
          <details><summary>Show command</summary><textarea aria-label="Agent connection command" value={connectCommand} readOnly /></details>
          <p>{agentPrompt}</p>
          <button type="button" className="review-link" onClick={() => void act('Copying…', async () => {
            await navigator.clipboard.writeText(agentPrompt);
            setCopied('prompt');
          })}>{copied === 'prompt' ? 'Prompt copied' : 'Copy strategy prompt'}</button>
        </div>}
        {thesis.variants.length ? <div className="thesis-rules">
          {thesis.variants.map(({ name, draft, hypothesis }) => <div className="thesis-proposal" key={labVariantRef(draft)}>
            <p><strong>{name}</strong><br />{hypothesis && <>{hypothesis}<br /></>}{describeLabRule(draft)}</p>
            <button type="button" className="review-link" aria-label={`Remove ${name}`} disabled={!!busy}
              onClick={() => void act('Removing proposal…', async () => {
                setThesis(await request(endpoint(thesis.id) + '/variants/' + encodeURIComponent(labVariantRef(draft)), connection.token, undefined, undefined, 'DELETE'));
              })}>Remove</button>
          </div>)}
        </div> : <p className="thesis-note">Connect Claude Code or Codex to work from your saved question.</p>}
        <div className="lab-actions">
          {!thesis.variants.length && <button type="button" className="button" disabled={!!busy} onClick={() => void act('Loading rules…', async () => {
            let next: Thesis | undefined;
            for (const kind of starterLabKinds) {
              const rule = labSignals[kind];
              next = await request<Thesis>(endpoint(thesis.id) + '/variants', connection.token, { name: rule.name, rules_json: { kind, threshold: rule.threshold } });
            }
            if (next) setThesis(next);
          })}>Load starter rules</button>}
          {thesis.variants.length >= 2 && <>
            <button type="button" className="button" disabled={!!busy || !(instrument?.sharedReplay || rounds?.history.length || trial?.status === 'complete')} onClick={() => void act('Replaying…', async () => {
              await request(endpoint(thesis.id) + '/replay', connection.token, {});
              setView('results');
              setThesis(await request(endpoint(thesis.id), connection.token));
            })}>Replay recorded tape</button>
            <label className="thesis-field thesis-duration">Capture duration<select value={duration} onChange={event => setDuration(Number(event.target.value))}>
              <option value={180}>3 minutes</option><option value={300}>5 minutes</option><option value={900}>15 minutes</option>
            </select></label>
            <button type="button" className="button primary" disabled={!!busy || trial?.status === 'recording' || campaignActive}
              onClick={() => startForward()}>Lock and start private round</button>
          </>}
          {trial?.execution && <button type="button" className="button" disabled={!!busy || trial.status === 'recording' || campaignActive}
            onClick={() => startForward({ repeatTrialId: trial.id })}>Repeat locked round</button>}
          {busy && <span role="status">{busy}</span>}
        </div>
        {thesis.variants.length >= 2 && <p className="thesis-note">The paired paper run uses long entries, a shared hold time and price cap, and the same 1s book cutoff for every variant.</p>}
        {trial && <div className="thesis-progress">
          <div role="status">
            <strong>{trial.status === 'recording' ? 'Forward trial recording' : trial.status === 'complete' ? 'Forward trial complete' : 'Forward trial interrupted'}</strong>
            {trial.error && <p>{trial.error}</p>}
            {trial.status === 'recording' && <p>Entries close at {localTime(trial.endsAt)}.
              {trial.exitCoverage && ' Phoenix recording continues through the last scheduled exit.'}</p>}
          </div>
          <LockedRules trial={trial} />
        </div>}
        <details className="evidence strategy-evidence"><summary>{campaignActive ? 'Manage active paper campaign' : 'Schedule repeated paper rounds'}</summary>
        <PaperCampaignPanel campaign={thesis.campaign} review={rounds?.campaignReview} latestTrial={trial} variants={thesis.variants}
          market={thesis.market ?? 'SOL-PERP'} notionalUsd={thesis.notionalUsd} busy={!!busy}
          start={updateCampaign} stop={campaignId => updateCampaign({ campaignId })} openRound={id => {
            setView('results');
            setSelectedRound(id);

          }} />
        </details>
        </details>}
      </>
    </section>
  );
}
