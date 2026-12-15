'use client';

import { useEffect, useState } from 'react';
import type { ArenaVisibility } from '@market-reps/arena-contract';
import { requestArena } from './arena-api';

type Row = { id: string; label: string; market: string; mode: string; published: boolean; scoreOnly?:boolean; forkable?:boolean; publicFork?:boolean;receiptsShared?:boolean; templateShared?:boolean; limitBps?:number };
export function useRunPublications(url: string, token: string, runId?: string) {
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setRows([]);
    setError('');
    requestArena<Row[]>(url, { headers: { authorization: 'Bearer ' + token }, signal: abort.signal })
      .then(result => { if (!abort.signal.aborted) setRows(result); })
      .catch(() => { if (!abort.signal.aborted) setError('Could not load visibility.'); });
    return () => abort.abort();
  }, [url, token, runId, attempt]);
  async function change(row: Row, body: {visibility:ArenaVisibility} | {receiptsShared:boolean}) {
    setBusy(true);
    setError('');
    try {
      const result = await requestArena<Partial<Row>>(url + '/' + encodeURIComponent(row.id), {
        method: 'PUT', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      setRows(current => current.map(v => v.id === row.id ? { ...v, ...result } : v));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update visibility.');
    } finally { setBusy(false); }
  }
  function button(row: Row) {
    const current = row.scoreOnly ? 'private' : row.published && row.publicFork ? 'public' :
      row.published || row.templateShared ? 'legacy' : 'unlisted';
    return <span className="publication-actions">
      <label>Arena visibility <select aria-label={'Arena visibility for '+row.label} disabled={busy} value={current}
        onChange={e => void change(row,{visibility:e.target.value as ArenaVisibility})}>
        <option value="unlisted">Workspace only</option>
        <option value="private">Private strategy · list score only</option>
        {row.forkable && <option value="public">Public strategy · anyone can fork</option>}
        {current === 'legacy' && <option disabled value="legacy">{row.published && row.templateShared?'Shared results and template':row.published?'Shared results':'Shared template'}</option>}
      </select></label>
      {row.published && !row.scoreOnly && <button type="button" disabled={busy} className="paper-action"
        onClick={()=>void change(row,{receiptsShared:!row.receiptsShared})}>{row.receiptsShared?'Unshare trade receipts':'Share trade receipts'}</button>}
    </span>;
  }
  return { rows, button, error, retry: () => retry(value => value + 1) };
}
