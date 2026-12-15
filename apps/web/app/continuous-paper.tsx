'use client';

import { useEffect, useRef, useState } from 'react';
import { requestArena } from './arena-api';

import type { ArenaExperiment } from '@market-reps/arena-contract';
import PaperHistory from './paper-history';
import { useRunPublications } from './run-publications';
import WorkspaceComparison from './workspace-comparison';
export type PaperVariant = {
  curve: number[];
  closed: number;
  closedNetUsd: number;
  id?:string;
  experiment?:ArenaExperiment;
  name: string;
  reference: string;
  fills: number;
  skips: number;
  position: number;
  feesUsd: number;
  fundingUsd: number;
  netUsd: number | null;
  lastDecision: string;
};
type Run = {
  id: string;
  market: string;
  status: string;
  error: string | null;
  lockedAt: number;
  commitment: string;
  attribution?: unknown[];
  summary: {
    lastAt: number;
    lastBookAt: number | null;
    bookAvailable: boolean;
    gaps: number;
    missingFunding: number;
    variants: PaperVariant[];
  } | null;
};
export default function ContinuousPaper({
  endpoint, workspaceId, onPaperWorkspace,
  token,
  version,
  rules,
  size, market,
}: {
  endpoint: string; workspaceId: string; onPaperWorkspace: (id: string | undefined) => void;
  token: string;
  version: number;
  rules: string[];
  size: number; market:string;
}) {
  const [run, setRun] = useState<Run | null>(null);
  const [loaded, setLoaded] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [history,setHistory] = useState<{experiments:{id:string;startedAt:number;arenaPath:string;status:string}[];next:number|null}>();
  const [cursor,setCursor] = useState<number>();
  const url = endpoint + '/continuous';
  useEffect(()=>{
    const abort=new AbortController();
    requestArena<NonNullable<typeof history>>(endpoint+'/experiments'+(cursor?'?before='+cursor:''),{signal:abort.signal,headers:{Authorization:'Bearer '+token}})
      .then(result=>{if (!abort.signal.aborted) setHistory(result);}).catch(()=>{if (!abort.signal.aborted) setHistory(undefined);});
    return ()=>abort.abort();
  },[endpoint,token,run?.id,cursor]);
  const publications = useRunPublications(endpoint + '/publications', token, run?.id);
  const hasRun = !!run;
  useEffect(() => { if (hasRun) onPaperWorkspace(workspaceId); }, [hasRun, workspaceId, onPaperWorkspace]);
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const operation = useRef(0);
  useEffect(() => {
    let alive = true;
    const stop = new AbortController();
    async function read() {
      const sequence = ++operation.current;
      try {
        const data = await requestArena<{ run: Run | null }>(url, {
          headers: { Authorization: 'Bearer ' + token },
          signal: stop.signal,
        });
        if (alive && sequence === operation.current) {
          setRun(data.run);
          setLoaded(true);
          setError('');
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : 'Paper service unavailable.');
      }
    }
    void read();
    const polling = setInterval(() => {
      if (!document.hidden) void read();
    }, 5000);
    return () => {
      alive = false;
      stop.abort();
      clearInterval(polling);
    };
  }, [url, token]);
  const summary = run?.summary;
  async function act(stop: boolean, preset?:string) {
    setBusy(true);
    setError('');
    try {
      const data = await requestArena<{ run: Run }>(url + (stop ? '/stop' : ''), {
        method: 'POST',
        headers,
        body: JSON.stringify(stop ? { runId: run?.id } : { reviewedVersion: version,preset }),
      });
      operation.current++;
      setRun(data.run);
      setLoaded(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to update paper run.');
    } finally {
      setBusy(false);
    }
  }
  const running = run?.status === 'running';
  const fresh = !!summary?.bookAvailable && summary.lastBookAt !== null && Date.now() - summary.lastBookAt <= 1000;
  if (!loaded && !error) return <p role="status">Loading paper runs…</p>;
  const publicationRows = new Map(summary?.variants.map(v => {
    const matches = publications.rows.filter(row => v.id ? row.id === v.id :
      row.mode === 'Continuous' && row.label === v.name && row.market === run?.market);
    return [v.reference, matches.length === 1 ? matches[0] : undefined];
  }));
  const experiment = run && Array.isArray(run.attribution);
  const otherRuns = experiment ? publications.rows : publications.rows.filter(row => !Array.from(publicationRows.values()).some(v => v?.id === row.id));
  const stopButton = running && <button className="paper-action" type="button" disabled={busy} onClick={() => void act(true)}>
    {busy ? 'Stopping…' : 'Stop paper run'}
  </button>;
  return (
    <section className="paper-session" aria-label="Continuous paper trading">
      {!!history?.experiments.length && <details className="paper-other-runs"><summary>Private experiment history</summary>
        {history.experiments.map(e=><p key={e.id}><a href={e.arenaPath}>SOL breakout · {new Date(e.startedAt).toLocaleString()} · {e.status} ↗</a></p>)}
        {history.next && <button onClick={()=>setCursor(history.next!)}>Earlier experiments</button>}{cursor && <button onClick={()=>setCursor(undefined)}>Latest experiments</button>}</details>}
      {experiment ? <a className="paper-action" href={'/arena?' + new URLSearchParams({workspace:workspaceId, run:run.id})}>Open experiment</a> : run && summary ? <WorkspaceComparison
        variants={summary.variants} market={run.market} status={run.status} lockedAt={run.lockedAt}
        lastBookAt={summary.lastBookAt} missingFunding={summary.missingFunding} fresh={fresh} stopButton={stopButton}
        publicationAction={v => { const row = publicationRows.get(v.reference); return row && publications.button(row); }}>
          <PaperHistory key={run.id} runId={run.id} url={url + '/' + run.id + '/ledger'} token={token}
            variants={summary.variants} running={running} />
        </WorkspaceComparison>
        : <h3>Continuous paper trading</h3>}
      {running && !summary && !experiment && stopButton}
      {!running && rules.length > 0 && <button className="paper-action" type="button" disabled={busy || !loaded} onClick={() => void act(false)}>
        {busy ? 'Starting…' : run ? 'Start new paper run' : 'Start continuous paper'}
      </button>}
      {otherRuns.length > 0 && <details className="paper-other-runs"><summary>Other runs</summary>
        {otherRuns.map(row => <div key={row.id}>{row.label} · {row.mode} {publications.button(row)}</div>)}
      </details>}
      {publications.error && <p role="alert">{publications.error} <button type="button" onClick={publications.retry}>Retry</button></p>}
      {!running && loaded && market==='SOL-PERP' && size===200000 && rules.length===0 &&
        <button className="button" type="button" disabled={busy} onClick={()=>void act(false,'sol-cohort-v1')}>Run SOL control experiments</button>}
      {(error || run?.error) && <p role="alert">{error || run?.error}</p>}
    </section>
  );
}
