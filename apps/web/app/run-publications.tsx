'use client';
import { useState } from 'react';
import { requestArena } from './arena-api';

type Row = { id: string; label: string; market: string; status: string; mode: string; published: boolean };
export default function RunPublications({ endpoint, token }: { endpoint: string; token: string }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  const url = endpoint + '/publications';
  async function load() {
    setBusy(true);
    setError('');
    try {
      setRows(await requestArena<Row[]>(url, { headers }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load runs.');
    } finally {
      setBusy(false);
    }
  }
  async function change(row: Row) {
    setBusy(true);
    setError('');
    try {
      const result = await requestArena<{ published: boolean }>(url + '/' + encodeURIComponent(row.id), {
        method: 'PUT',
        headers,
        body: JSON.stringify({ published: !row.published }),
      });
      setRows((current) => current.map((r) => (r.id === row.id ? { ...r, published: result.published } : r)));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not change publication.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      className="research-options"
      onToggle={(e) => {
        if (e.currentTarget.open) void load();
      }}
    >
      <summary>Publish runs to the Arena</summary>
      <p>
        Publish the strategy name, credited agent and performance for a single run. Your strategy rules stay private.
      </p>
      {rows.map((row) => (
        <div key={row.id}>
          <strong>{row.label}</strong> · {row.market} · {row.mode} · {row.status}{' '}
          <button type="button" disabled={busy} onClick={() => void change(row)}>
            {row.published ? 'Unpublish' : 'Publish'}
          </button>
        </div>
      ))}
      {!rows.length && !error && <p>{busy ? 'Loading runs…' : 'Start a run to publish its results.'}</p>}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
