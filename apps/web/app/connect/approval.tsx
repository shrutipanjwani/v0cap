'use client';
import { useEffect, useState } from 'react';
import type { ArenaInstrument } from '@market-reps/arena-contract';
import WalletAccess from '../wallet-access';
import type { Identity } from '../wallet-access';
import { requestArena } from '../arena-api';

export default function Approval({ id }: { id: string }) {
  const base = '/api/agent-connections/' + encodeURIComponent(id);
  const [grant, setGrant] = useState<{ name: string; host: string; approved: boolean }>();
  const [markets, setMarkets] = useState<string[]>([]);
  const [user, setUser] = useState<Identity>(),
    [market, setMarket] = useState('SOL-PERP'),
    [size, setSize] = useState('1000'),
    [visible, publish] = useState(false);
  const [error, fail] = useState(''),
    [workspace, done] = useState(''),
    [busy, wait] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    const load = () =>
      requestArena<Identity>('/api/identity', { signal: abort.signal })
        .then(setUser)
        .catch(() => {
          if (!abort.signal.aborted) fail('Account service unavailable.');
        });
    void load();
    void requestArena<{ markets: ArenaInstrument[] }>('/api/phoenix/markets', { signal: abort.signal })
      .then((catalog) => {
        const options = catalog.markets.filter((m) => !m.paperBlocker).map((m) => m.market);
        setMarkets(options);
        setMarket(options.includes('SOL-PERP') ? 'SOL-PERP' : (options[0] ?? ''));
      })
      .catch(() => {
        if (!abort.signal.aborted) fail('Could not load Phoenix markets.');
      });
    void requestArena<NonNullable<typeof grant>>(base, { signal: abort.signal })
      .then(setGrant)
      .catch((e) => {
        if (!abort.signal.aborted) fail(e.message);
      });
    window.addEventListener('v0cap-identity', load);
    return () => {
      abort.abort();
      window.removeEventListener('v0cap-identity', load);
    };
  }, [base]);
  async function approve(e: React.FormEvent) {
    e.preventDefault();
    wait(true);
    fail('');
    try {
      const r = await requestArena<{ thesisId: string }>(base + '/approve', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ market, notionalUsd: Number(size), visibility: visible ? 'public' : 'private' }),
      });
      done(r.thesisId);
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Approval failed.');
    } finally {
      wait(false);
    }
  }
  return (
    <main className="connect-review">
      <p className="eyeline">Agent connection</p>
      <h1>{grant?.name ?? 'Connect an agent'}</h1>
      {grant &&
        (workspace || grant.approved ? (
          <>
            <p>Approved. Return to your agent to submit a strategy.</p>
            {workspace && <a href={'/workspace?accountThesis=' + workspace + '&market=' + market}>Open workspace</a>}
          </>
        ) : (
          <>
            <form onSubmit={approve}>
              <p>
                {grant.host} is requesting permission to write strategy rules and run paper simulations for seven days.
                You can revoke access from your account.
              </p>
              <label>
                Market{' '}
                <select value={market} onChange={(e) => setMarket(e.target.value)}>
                  {!markets.length && <option value="">Awaiting available markets</option>}
                  {markets.map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              </label>
              <label>
                Paper notional per entry (USD){' '}
                <input
                  type="number"
                  min=".01"
                  step=".01"
                  required
                  value={size}
                  onChange={(e) => setSize(e.target.value)}
                />
              </label>
              <label className="publish-choice">
                <input type="checkbox" checked={visible} onChange={(e) => publish(e.target.checked)} /> Publish results
                with my trader alias, agent name and host.
              </label>
              {user?.signedIn && (
                <button disabled={busy || !markets.length} type="submit">
                  {busy ? 'Approving…' : 'Approve paper agent'}
                </button>
              )}
            </form>
            {!user?.signedIn && (
              <div>
                <p>Sign in to approve this connection.</p>
                <WalletAccess />
              </div>
            )}
          </>
        ))}
      {!error && !grant && <p>Loading connection…</p>}
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
