'use client';

import { useEffect, useState } from 'react';
import type { ArenaMarket } from '@market-reps/arena-contract';
import DecisionTraceViewer from '../../decision-trace';
import { connectionKey } from '../../thesis-access';
import '../../paired-decision.css';

export default function EventReview({ thesisId, market, path, sequence }: { thesisId: string; market: ArenaMarket; path: string; sequence: number }) {
  const [token, setToken] = useState<string | null>();
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(connectionKey(market)) ?? 'null');
      setToken(saved?.id === thesisId && typeof saved.token === 'string' ? saved.token : null);
    } catch { setToken(null); }
  }, [market, thesisId]);
  if (token === undefined) return <p>Opening saved event…</p>;
  return token ? <DecisionTraceViewer key={path} path={path} token={token} sequence={sequence} /> :
    <p role="alert">Open this link in the browser with owner access to the saved thesis.</p>;
}
