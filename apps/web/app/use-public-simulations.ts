'use client';
import { requestArena } from './arena-api';
import { useEffect, useState } from 'react';
import type { ArenaSimulation } from '@market-reps/arena-contract';

export function usePublicSimulations(initial?: ArenaSimulation[]) {
  const [published, setPublished] = useState<ArenaSimulation[]>(initial ?? []);
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>(initial ? 'ready' : 'loading');
  useEffect(() => {
    const controller = new AbortController();
    const stream = new EventSource('/api/arena/live');
    let receivedStream = false;
    let pending = false;
    function accept(rows: ArenaSimulation[]) {
      if (!Array.isArray(rows)) throw new Error('Invalid Arena snapshot.');
      setPublished(rows);
      setStatus('ready');
    }
    async function snapshot() {
      if (receivedStream || pending) return;
      pending = true;
      try {
        const rows = await requestArena<ArenaSimulation[]>('/api/arena/simulations', {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
        });
        if (!controller.signal.aborted && !receivedStream) accept(rows);
      } catch {
        if (!controller.signal.aborted && !receivedStream) { setStatus('unavailable'); }
      } finally { pending = false; }
    }
    stream.onmessage = event => {
      try {
        accept(JSON.parse(event.data));
        receivedStream = true;
      } catch { receivedStream = false; void snapshot(); }
    };
    stream.onerror = () => { receivedStream = false; setStatus('unavailable'); void snapshot(); };
    void snapshot();
    const retry = window.setInterval(snapshot, 15_000);
    return () => { controller.abort(); stream.close(); window.clearInterval(retry); };
  }, []);
  return { published, status };
}
