'use client';
import { useEffect, useState } from 'react';
import type { ArenaSimulation } from '@market-reps/arena-contract';

export function usePublicSimulations() {
  const [published, setPublished] = useState<ArenaSimulation[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  useEffect(() => {
    const stream = new EventSource('/api/arena/live');
    stream.onmessage = (event) => {
      try {
        const rows: ArenaSimulation[] = JSON.parse(event.data);
        setPublished(rows);
        setStatus('ready');
      } catch { setStatus('unavailable'); }
    };
    stream.onerror = () => { setPublished([]); setStatus('unavailable'); };
    return () => stream.close();
  }, []);
  return { published, status };
}
