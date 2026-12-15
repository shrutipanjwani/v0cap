'use client';

import { useEffect, useState } from 'react';
import { requestArena } from './arena-api';

type Row = { id: string; label: string; market: string; mode: string; published: boolean;receiptsShared?:boolean; templateShared?:boolean; limitBps?:number };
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
  async function change(row: Row, field:'published'|'templateShared'|'receiptsShared') {
    setBusy(true);
    setError('');
    try {
      const result = await requestArena<Partial<Pick<Row,'published'|'templateShared'|'receiptsShared'>>>(url + '/' + encodeURIComponent(row.id), {
        method: 'PUT', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ [field]: !row[field] }),
      });
      if (typeof result[field] !== 'boolean') throw Error('Sharing update was not confirmed.');
      setRows(current => current.map(v => v.id === row.id ? { ...v, [field]: result[field], ...(field==='published' && !result.published && {receiptsShared:false}) } : v));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update visibility.');
    } finally { setBusy(false); }
  }
  function button(row: Row) {
    const action = row.published ? 'Unshare results' : 'Share results';
    const fork = row.templateShared ? 'Unshare template' : 'Share as a template';
    return <span className="publication-actions"><button type="button" className="paper-action" disabled={busy}
      aria-label={action+' for '+row.label} onClick={() => void change(row,'published')}>{action}</button>
      {row.published && <button type="button" disabled={busy} className="paper-action" onClick={()=>void change(row,'receiptsShared')}>{row.receiptsShared?'Unshare trade receipts':'Share trade receipts'}</button>}
      {typeof row.templateShared === 'boolean' && <button type="button" disabled={busy} className="paper-action"
        aria-label={fork+' for '+row.label} onClick={() => void change(row,'templateShared')}>{fork}</button>}</span>;
  }
  return { rows, button, error, retry: () => retry(value => value + 1) };
}
