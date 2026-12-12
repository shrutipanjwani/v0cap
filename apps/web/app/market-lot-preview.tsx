'use client';

import { useRef, useState } from 'react';
import { requestArena } from './arena-api';

type Preview = { market: string; baseUnits: number; largestQuoteUsd: number; capUsd: number; receivedAt: number; slot: number };

export default function MarketLotPreview({ market }: { market: string }) {
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const pending = useRef(false);
  async function check() {
    if (pending.current) return;
    pending.current = true;
    setLoading(true);
    setError('');
    setPreview(undefined);
    try { setPreview(await requestArena<Preview>('/api/phoenix/markets/' + encodeURIComponent(market) + '/paper-quote', {})); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Book unavailable.'); }
    finally { pending.current = false; setLoading(false); }
  }
  return <details className="research-options"><summary>One-lot paper quote</summary>
    <button type="button" className="review-link" disabled={loading} onClick={check}>{loading ? 'Checking Phoenix…' : 'Check ' + market + ' against $10 cap'}</button>
    <p role="status">{error || (preview && `${preview.baseUnits} ${market.split('-PERP')[0]} per lot · largest quote $${preview.largestQuoteUsd.toFixed(6)} · within $${preview.capUsd} cap at slot ${preview.slot}.`)}</p>
  </details>;
}
