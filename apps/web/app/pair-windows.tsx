'use client';
import CoinGeckoSource from './coingecko-source';
import { useEffect, useState } from 'react';
import { requestArena } from './arena-api';

type WindowEvidence = {
  window_at: number;
  decision_at: number;
  divergence_at: number | null;
  control: string;
  challenger: string;
  coingecko_snapshot_age_ms: number | null;
  coingecko_eight_venues_fresh:boolean;
  phoenix_l2: { slot: number; bids: [number, number][]; asks: [number, number][] };
};

export default function PairWindows({ id, title, decision }: { id: string; title: string; decision?: number }) {
  const pinned = typeof decision === 'number' && Number.isSafeInteger(decision + 1) && decision > 0;
  const path = '/api/arena/experiments/' + encodeURIComponent(id) + '/windows' + (pinned ? '?before=' + (decision + 1) : '');
  const [windows, setWindows] = useState<WindowEvidence[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const result = await requestArena<{ windows: WindowEvidence[] }>(path, { signal: abort.signal });
        if (!abort.signal.aborted) { setWindows(result.windows); setFailed(false); }
      } catch {
        if (!abort.signal.aborted) { setWindows([]); setFailed(true); }
      } finally {
        if (!abort.signal.aborted && !pinned) timer = setTimeout(read, 15000);
      }
    }
    void read();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [path, pinned]);
  return <section id="decision-windows" className="experiment-comparison" aria-label="Published decision windows">
    <h3>{title}</h3>
    {windows.length ? <div className="board-scroll"><table>
      <thead><tr>{['Decision (UTC)', 'Control', 'Challenger', 'Phoenix slot', 'Best bid / ask'].map(label=><th key={label}>{label}</th>)}<th><CoinGeckoSource /> age</th></tr></thead>
      <tbody>{windows.map(w=><tr key={w.window_at}>
        <th scope="row"><time dateTime={new Date(w.decision_at).toISOString()}>{new Date(w.decision_at).toISOString().slice(11,19)}</time>{w.divergence_at!==null && <small>Diverged</small>}</th>
        <td>{w.control}</td><td>{w.challenger}</td><td>{w.phoenix_l2.slot}</td>
        <td>{w.phoenix_l2.bids[0]?.[0]} / {w.phoenix_l2.asks[0]?.[0]}</td>
        <td>{w.coingecko_snapshot_age_ms===null?'Awaiting snapshot':Math.floor(w.coingecko_snapshot_age_ms/1000)+'s'}{w.coingecko_snapshot_age_ms!==null && !w.coingecko_eight_venues_fresh && <small>Insufficient fresh venues</small>}</td>
      </tr>)}</tbody></table></div> : <p>{failed?'Published decision evidence unavailable.':'Waiting for a decision window.'}</p>}
    <a href={path}>Inspect published L2 evidence</a>
  </section>;
}
