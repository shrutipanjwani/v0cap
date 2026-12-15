'use client';

import CoinGeckoSource from './coingecko-source';
import { useEffect, useState } from 'react';
import { requestArena } from './arena-api';
import type { PaperVariant } from './continuous-paper';

type LedgerPage = {
  next: number | null;
  entries: {
    sequence: number;
    at: number;
    changes: {
      windows?: { experiment_id:string; cohort_start_slot:number; coingecko_snapshot_id:string|null; decision_at:number;
        snapshot_age_ms:number|null; snapshot_usable:boolean; slot:number; actions: string[] }[];
      decisions: { reference: string; action: string; dispersionBps?: number }[];
      accounts: { reference: string; leg: string; filledBaseLots: string; reason?: string; feeQuoteLots: string }[];
      funding: { reference: string; paymentQuoteLots: string }[];
      intents: { reference: string; orderId: number; leg: string }[];
    };
  }[];
};
type Entry = LedgerPage['entries'][number];
type Props = { url: string; token: string; runId: string; variants: PaperVariant[]; running: boolean };
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 });

function eventUrl(runId: string, sequence: number) {
  const url = new URL(window.location.href);
  url.searchParams.set('ledgerRun', runId);
  url.searchParams.set('decision', String(sequence));
  url.hash = 'paper-activity';
  return url.href;
}

function LedgerEvent({ entry, labels, runId }: { entry: Entry; labels: Map<string, string>; runId: string }) {
  const { at, changes, sequence } = entry;
  const label = (ref: string) => labels.get(ref) ?? ref;
  const window = changes.windows?.[0];
  const diverged = window && new Set(window.actions).size > 1;
  return <article className="paper-event">
    <header><a href={eventUrl(runId, sequence)} title="Link to this ledger event"><time dateTime={new Date(at).toISOString()}>{new Date(at).toLocaleTimeString()}</time></a>
      {diverged && <strong>Decisions diverged</strong>}
      {window && <span>Phoenix slot {window.slot} · {window.snapshot_age_ms === null ? 'No CoinGecko snapshot' : <> <CoinGeckoSource /> snapshot {Math.floor(window.snapshot_age_ms / 1000)}s old</>}</span>}
    </header>
    {changes.decisions.map(d => {
      const intent = changes.intents.find(i => i.reference === d.reference);
      const gated = d.action.startsWith('Price dispersion above ') || d.action === 'Awaiting eight fresh CoinGecko contract prices';
      const outcome = intent ? intent.leg === 'entry' ? 'Enter' : 'Exit' : gated ? 'Gate skipped' : window ? 'Hold' : '';
      return <div key={d.reference} className="paper-feed-decision">
        <div><b>{label(d.reference)}</b>{outcome && <span className="paper-verdict">{outcome}</span>}</div>
        <p>{d.action}{typeof d.dispersionBps === 'number' && ' · ' + d.dispersionBps.toFixed(2) + ' bps price dispersion'}</p>
      </div>;
    })}
    {changes.intents.map(i => <div className="paper-event-row" key={i.reference + i.orderId}><b>{label(i.reference)}</b><span>Paper {i.leg} order #{i.orderId} submitted</span></div>)}
    {changes.accounts.map((f, i) => <div className="paper-event-row" key={i}><b>{label(f.reference)}</b><span>{f.leg} · {f.filledBaseLots} lots filled · {dollars.format(Number(f.feeQuoteLots) / 1e6)} fee {f.reason && '· ' + f.reason}</span></div>)}
    {changes.funding.map(f => <div className="paper-event-row" key={f.reference}><b>{label(f.reference)}</b><span>{dollars.format(Number(f.paymentQuoteLots) / 1e6)} funding</span></div>)}
  </article>;
}

export default function PaperHistory({ url, token, runId, variants, running }: Props) {
  const [before, setBefore] = useState<number | undefined>(() => {
    const query = new URLSearchParams(window.location.search);
    const sequence = Number(query.get('decision'));
    if (query.get('ledgerRun') === runId && sequence > 0 && Number.isSafeInteger(sequence + 1)) return sequence + 1;
  });
  const [expanded, expand] = useState(false);
  const [page, setPage] = useState<LedgerPage>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    setPage(undefined);
    async function read() {
      try {
        const data = await requestArena<LedgerPage>(url + (before ? '?before=' + before : ''), {
          headers: { Authorization: 'Bearer ' + token }, signal: abort.signal,
        });
        if (!abort.signal.aborted) { setPage(data); setError(false); }
      } catch { if (!abort.signal.aborted) setError(true); }
      finally {
        if (!abort.signal.aborted && running && !before) timer = setTimeout(read, 15000);
      }
    }
    void read();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [url, token, before, running]);
  const labels = new Map(variants.map(v => [v.reference, v.name]));
  const entries = page?.entries ?? [];
  const divergence = entries.find(e => e.changes.windows?.some(w => new Set(w.actions).size > 1));
  const recent = entries.slice(0, 2);
  if (!before && divergence && !recent.includes(divergence)) recent.push(divergence);
  const visible = expanded ? entries : recent;
  return <section id="paper-activity" className="paper-activity" aria-label="Decision and fill ledger">
    <header><h3>Recent decisions</h3><div>
      {before && <button type="button" onClick={() => { setBefore(undefined); expand(false); }}>Latest events</button>}
      {entries.length > 1 && <button type="button" aria-expanded={expanded} onClick={() => expand(!expanded)}>{expanded ? 'Show summary' : 'Full ledger'}</button>}
    </div></header>
    {error && <p role="alert">Could not refresh the ledger.</p>}
    {!page && !error && <p>Loading decisions…</p>}
    {page && !entries.length && <p>No ledger events yet.</p>}
    <div className="paper-feed-list">{visible.map(entry => <LedgerEvent key={entry.sequence} entry={entry} labels={labels} runId={runId} />)}</div>
    {expanded && page?.next && <button type="button" onClick={() => setBefore(page.next!)}>Earlier events</button>}
  </section>;
}
