'use client';

import { useEffect, useRef, useState } from 'react';
import { requestArena } from './arena-api';

type Variant = {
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
  summary: {
    lastAt: number;
    lastBookAt: number | null;
    bookAvailable: boolean;
    gaps: number;
    missingFunding: number;
    variants: Variant[];
  } | null;
};
type Visit = { id: string; fills: number; skips: number };
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });

type LedgerPage = {
  next: number | null;
  entries: {
    sequence: number;
    at: number;
    changes: {
      decisions: { reference: string; action: string }[];
      accounts: { reference: string; leg: string; filledBaseLots: string; reason?: string; feeQuoteLots: string }[];
      funding: { reference: string; paymentQuoteLots: string }[];
      intents: { reference: string; orderId: number; leg: string }[];
    };
  }[];
};
function PaperHistory({ url, token, variants }: { url: string; token: string; variants: Variant[] }) {
  const [open, setOpen] = useState(false),
    [before, setBefore] = useState<number>(),
    [page, setPage] = useState<LedgerPage>(),
    [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    const stop = new AbortController();
    setPage(undefined);
    setError('');
    requestArena<LedgerPage>(url + (before ? '?before=' + before : ''), {
      headers: { Authorization: 'Bearer ' + token },
      signal: stop.signal,
    })
      .then((data) => {
        if (!stop.signal.aborted) setPage(data);
      })
      .catch(() => {
        if (!stop.signal.aborted) setError('Could not load the paper ledger.');
      });
    return () => stop.abort();
  }, [url, token, open, before]);
  const label = (ref: string) => variants.find((v) => v.reference === ref)?.name ?? ref;
  return (
    <details
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        if (!e.currentTarget.open) setBefore(undefined);
      }}
    >
      <summary>Inspect decision and fill ledger</summary>
      {error && <p role="alert">{error}</p>}
      {open && !page && !error && <p>Loading ledger…</p>}
      {page && (
        <>
          {!page.entries.length && <p>Waiting for the first decision.</p>}
          <ol>
            {page.entries.map(({ sequence, at, changes }) => (
              <li key={sequence}>
                <time dateTime={new Date(at).toISOString()}>{new Date(at).toLocaleTimeString()}</time>
                {changes.decisions.map((d) => (
                  <div key={'decision' + d.reference}>
                    {label(d.reference)} · {d.action.replaceAll('-', ' ')}
                  </div>
                ))}
                {changes.intents.map((i) => (
                  <div key={'intent' + i.reference + i.orderId}>
                    {label(i.reference)} · {i.leg} order #{i.orderId}
                  </div>
                ))}
                {changes.accounts.map((f, i) => (
                  <div key={'fill' + i}>
                    {label(f.reference)} · {f.leg} · {f.filledBaseLots} lots filled ·{' '}
                    {money.format(Number(f.feeQuoteLots) / 1e6)} fee {f.reason && '· ' + f.reason.replaceAll('-', ' ')}
                  </div>
                ))}
                {changes.funding.map((f) => (
                  <div key={'funding' + f.reference}>
                    {label(f.reference)} · {money.format(Number(f.paymentQuoteLots) / 1e6)} funding
                  </div>
                ))}
              </li>
            ))}
          </ol>
          {page.next && (
            <button className="button" onClick={() => setBefore(page.next!)}>
              Earlier events
            </button>
          )}
          {before && (
            <button className="button" onClick={() => setBefore(undefined)}>
              Latest events
            </button>
          )}
        </>
      )}
    </details>
  );
}

export default function ContinuousPaper({
  url,
  token,
  version,
  rules,
  size,
}: {
  url: string;
  token: string;
  version: number;
  rules: string[];
  size: number;
}) {
  const [run, setRun] = useState<Run | null>(null);
  const [loaded, setLoaded] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const previous = useRef<Visit | null>(null);
  const key = 'v0cap-paper-visit:' + url;
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const operation = useRef(0);
  useEffect(() => {
    let alive = true;
    const stop = new AbortController();
    try {
      previous.current = JSON.parse(localStorage.getItem(key) ?? 'null');
    } catch {}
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
  }, [url, token, key]);
  const summary = run?.summary,
    fills = summary?.variants.reduce((sum, row) => sum + row.fills, 0) ?? 0,
    skips = summary?.variants.reduce((sum, row) => sum + row.skips, 0) ?? 0;
  useEffect(() => {
    if (run && summary)
      try {
        localStorage.setItem(key, JSON.stringify({ id: run.id, fills, skips }));
      } catch {}
  }, [key, run, summary, fills, skips]);
  async function act(stop: boolean) {
    setBusy(true);
    setError('');
    try {
      const data = await requestArena<{ run: Run }>(url + (stop ? '/stop' : ''), {
        method: 'POST',
        headers,
        body: JSON.stringify(stop ? { runId: run?.id } : { reviewedVersion: version }),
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
  const running = run?.status === 'running',
    prior = previous.current;
  const fresh = summary?.bookAvailable && summary.lastBookAt && Date.now() - summary.lastBookAt <= 1000;
  return (
    <section className="thesis-progress" aria-label="Continuous paper trading">
      <h3>Continuous paper trading</h3>
      {run && (
        <p>
          <strong>
            {running
              ? fresh
                ? 'Receiving Phoenix books'
                : 'Waiting for a fresh book'
              : run.status === 'stopped'
                ? 'Stopped'
                : 'Recording interrupted'}
          </strong>{' '}
          · {run.market} · locked {new Date(run.lockedAt).toLocaleString()} ·{' '}
          <code title={run.commitment}>{run.commitment.slice(0, 12)}</code>
        </p>
      )}
      {summary && (
        <>
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  {['Frozen strategy', 'Filled orders', 'Open size', 'Fees', 'Funding received', 'Net P&L'].map((s) => (
                    <th key={s} scope="col">
                      {s}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {summary.variants.map((row) => (
                  <tr key={row.reference}>
                    <th scope="row">{row.name}</th>
                    <td>{row.fills}</td>
                    <td>
                      {number.format(row.position)} {run!.market.replace(/-PERP$/, '')}
                    </td>
                    <td>{money.format(row.feesUsd)}</td>
                    <td>{summary.missingFunding ? 'Pending' : money.format(row.fundingUsd)}</td>
                    <td>
                      {row.netUsd === null || (running && row.position !== 0 && !fresh)
                        ? 'Awaiting evidence'
                        : !row.fills
                          ? 'No fills'
                          : money.format(row.netUsd)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            {summary.lastBookAt
              ? 'Last book ' + new Date(summary.lastBookAt).toLocaleTimeString()
              : 'Waiting for first Phoenix book'}{' '}
            · {skips} rule checks skipped
            {summary.missingFunding > 0 && ' · ' + summary.missingFunding + ' funding settlements pending'}
          </p>
          {run && (
            <PaperHistory key={run.id} url={url + '/' + run.id + '/ledger'} token={token} variants={summary.variants} />
          )}
          {prior?.id === run?.id && prior && (
            <p>
              Since your previous visit · {fills - prior.fills} new fills · {skips - prior.skips} additional skipped
              checks
            </p>
          )}
        </>
      )}
      {!running && (
        <p>
          Freeze {rules.length === 1 ? rules[0] : rules.length + ' strategy variants'} at {money.format(size)} per
          entry. The server trades paper on fresh Phoenix books until you stop it.
        </p>
      )}
      {running && <p>Stopping freezes the paper ledger, including any remaining position.</p>}
      <button
        className="button"
        type="button"
        disabled={busy || !loaded || (!running && !rules.length)}
        onClick={() => void act(running)}
      >
        {busy ? 'Updating…' : running ? 'Stop paper run' : run ? 'Start new paper run' : 'Start continuous paper'}
      </button>
      {(error || run?.error) && <p role="alert">{error || run?.error}</p>}
    </section>
  );
}
