'use client';
import { useEffect, useState } from 'react';
import { btcSettings, type BtcExperiment, type ArenaInstrument, type DispersionExperiment } from '@market-reps/arena-contract';
import WalletAccess from '../wallet-access';
import type { Identity } from '../wallet-access';
import { requestArena } from '../arena-api';

export default function Approval({ id }: { id: string }) {
  const base = '/api/agent-connections/' + encodeURIComponent(id);
  const [grant, setGrant] = useState<{ name: string; host: string; approved: boolean; experiment?: DispersionExperiment|BtcExperiment }>();
  const [markets, setMarkets] = useState<string[]>([]);
  const [user, setUser] = useState<Identity>(),
    [market, setMarket] = useState('SOL-PERP'),
    [size, setSize] = useState('1000');
  const [error, fail] = useState(''),
    [workspace, done] = useState(''),
    [busy, wait] = useState(false);
  const [catalogError,setCatalogError]=useState('');
  useEffect(() => {
    const abort = new AbortController();
    const load = async () => {
      try {
        const [identity,connection] = await Promise.all([
          requestArena<Identity>('/api/identity',{signal:abort.signal}),
          requestArena<NonNullable<typeof grant>>(base,{signal:abort.signal}),
        ]);
        if (!abort.signal.aborted) {setUser(identity);setGrant(connection);}
      } catch(e) {if (!abort.signal.aborted) fail(e instanceof Error ? e.message : 'Connection unavailable.');}
    };
    void load();
    void requestArena<{ markets: ArenaInstrument[] }>('/api/phoenix/markets', { signal: abort.signal })
      .then((catalog) => {
        const options = catalog.markets.filter((m) => !m.paperBlocker).map((m) => m.market);
        setMarkets(options);
        setMarket(options.includes('SOL-PERP') ? 'SOL-PERP' : (options[0] ?? ''));
      })
      .catch(() => {
        if (!abort.signal.aborted) setCatalogError('Could not load Phoenix markets. Refresh to retry.');
      });
    window.addEventListener('v0cap-identity', load);
    return () => {
      abort.abort();
      window.removeEventListener('v0cap-identity', load);
    };
  }, [base]);
  const plan = grant?.experiment;
  const [target,choose]=useState('');
  const available=user?.workspaces.filter(w=>w.notionalUsd&&(w.grantExpires??0)<=Date.now())??[];
  const existing=!plan?available.find(w=>w.id===target):undefined;
  async function approve(e: React.FormEvent) {
    e.preventDefault();
    wait(true);
    fail('');
    try {
      const r = await requestArena<{ thesisId: string; arenaPath?:string }>(base + '/approve', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ existingId:existing?.id,market:plan?.market ?? existing?.market ?? market, notionalUsd:plan?.notionalUsd ?? existing?.notionalUsd ?? Number(size), visibility: 'private' }),
      });
      if (r.arenaPath) window.location.assign(r.arenaPath);
      else done(r.thesisId);
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Approval failed.');
    } finally {
      wait(false);
    }
  }
  return (
    <main className="approval-card">
      <p className="approval-caption">Agent connection</p>
      <h1>{grant?.name ?? 'Connect an agent'}</h1>
      {grant &&
        (workspace || (grant.approved && !plan) ? (
          <>
            <p>This paper connection has been approved.</p>
            {!user?.signedIn && <WalletAccess/>}
            {user?.signedIn && !workspace && <a href="/your-strategies">Your strategies</a>}
            {workspace && <a href={'/arena?workspace=' + encodeURIComponent(workspace)}>Open workspace</a>}
          </>
        ) : (
          <>
            <form onSubmit={approve}>
              <p>
                {grant.host} is requesting permission to write strategy rules and run paper simulations for seven days.
                You can revoke access from your account.
              </p>
              {plan ? <section className="approval-plan">
                <h2>{plan.market==='BTC-PERP'?btcSettings[plan.preset].name:'SOL breakout comparison'}</h2>
                <p>Phoenix {plan.market} · ${plan.notionalUsd.toLocaleString('en-US')} paper per strategy</p>
                {plan.market==='BTC-PERP' ? <p>{btcSettings[plan.preset].parameter} · {plan.values.join(' / ')} · original first</p> : <><p>Buy above the prior 15-minute high when eight-venue dispersion is within the limit.</p>
                <ol>{plan.limitsBps.map((limit,i)=><li key={limit}><b>{i === 0 ? 'Your original' : 'Variation '+i}</b> · {limit} bps</li>)}</ol></>}
              </section> : <>
              {available.length>0&&<label>Paper workspace
                <select value={target} onChange={e=>choose(e.target.value)}>
                  <option value="">New workspace</option>
                  {available.map(w=><option key={w.id} value={w.id}>{w.title} · {w.id.slice(0,8)}</option>)}
                </select>
              </label>}
              {existing?<section className="approval-plan"><h2>{existing.title}</h2>
                <p>{existing.market} · ${existing.notionalUsd?.toLocaleString('en-US')} paper per strategy</p>
                <p>This agent can read existing private rules and trade history, edit drafts and start or stop paper runs in this workspace.</p>
              </section>:<>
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
              </>}</>}
              {!plan && !existing && catalogError && <p role="alert">{catalogError}</p>}
              <p>Runs start private. You can publish individual results from your workspace.</p>
              {user?.signedIn && (
                <button disabled={busy || (!plan && (target ? !existing : !markets.length))} type="submit">
                  {busy ? 'Opening workspace…' : plan ? (grant.approved ? 'Open paper experiment' : 'Approve paper workspace') : 'Approve paper agent'}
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
