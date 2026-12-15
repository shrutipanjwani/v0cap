'use client';
import CoinGeckoSource from '../coingecko-source';
import { useRouter } from 'next/navigation';
import { DecisionNav, DecisionSource, workspaceToken, utc as stamp } from './decision-nav';
import { useEffect, useState } from 'react';
import { requestArena } from '../arena-api';
import { useDashboardAccount } from '../dashboard';
import PacketInspector from './packet-inspector';
import BookLevels from './book-levels';
import SignalGraph from './signal-graph';
import { describe, savedReadings, type Entry, type Result } from './decision-evidence';
export default function RunSignals({
  workspace,
  run,
  sequence,
  selection,
}: {
  workspace: string;
  run: string;
  sequence?: string;
  selection?: string;
}) {
  const router = useRouter();
  const [history, save] = useState<Entry[]>([]);
  const { identity } = useDashboardAccount();
  const owned = !!identity?.workspaces.some((w) => w.id === workspace);
  const account = JSON.stringify([identity?.signedIn, identity?.wallet, owned, selection]);
  const [response, set] = useState<{ result: Result; account: string }>(),
    [error, fail] = useState(''),
    [rev, retry] = useState(0);
  const query = new URLSearchParams({ view: 'signals', workspace, run });
  if (selection) query.set('selection', selection);
  const href = (s?: number) => '/terminal?' + query + (s ? '&sequence=' + s : '');
  useEffect(() => {
    const c = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    fail('');
    const root = '/api/theses/' + encodeURIComponent(workspace) + '/continuous/' + encodeURIComponent(run);
    const token = workspaceToken(workspace, owned);
    const params = new URLSearchParams({ selection: selection ?? '0' });
    if (sequence) params.set('sequence', sequence);
    async function read() {
      try {
        const init = { headers: { Authorization: 'Bearer ' + token }, signal: c.signal };
        const r = await requestArena<Result>(root + '/inspect?' + params, init);
        const p = r.packet;
        const prior = p?.previous
          ? await requestArena<{ entries: Entry[] }>(root + '/ledger?before=' + p.sequence, init).catch(
              () => null,
            )
          : null;
        if (!c.signal.aborted) {
          set({ result: r, account });
          save(prior?.entries.reverse() ?? []);
          fail('');
        }
      } catch (e) {
        if (!c.signal.aborted) {
          set(undefined);
          fail(e instanceof Error ? e.message : 'Run unavailable.');
        }
      } finally {
        if (!sequence && !c.signal.aborted) timer = setTimeout(read, 3000);
      }
    }
    void read();
    return () => {
      c.abort();
      clearTimeout(timer);
    };
  }, [workspace, run, sequence, rev, account, owned, selection]);
  const result = response?.account === account ? response.result : undefined;
  const chosen = result?.names[Number(selection ?? 0)];
  const p = result?.packet,
    book = p?.book,
    base = result?.market.replace('-PERP', '');
  const amount = (s: string) =>
    result?.decimals == null
      ? s + ' lots'
      : (Number(s) / 10 ** result.decimals).toLocaleString('en-US', { maximumFractionDigits: 12 }) +
        ' ' +
        base;
  const name = (ref: string) => result?.names.find((n) => n.reference === ref)?.name ?? ref;
  const other =
    result?.graph?.outputs.find(
      (o, i) => i > 0 && o.reference === result.names[Number(selection)]?.reference,
    ) ?? result?.graph?.outputs[1];
  const first = result?.graph?.outputs[0];
  const entries: Entry[] = p
    ? [
        ...history,
        { at: p.at, sequence: p.sequence, changes: { ...p, signalReadings: p.values ? [p.values] : [] } },
      ]
    : [];
  const points = entries.map(({ at, sequence: id, changes }) => {
    const values = savedReadings(result?.graph, changes);
    const a = first && values?.[first.entry],
      b = other && values?.[other.entry];
    const split = typeof a === 'boolean' && typeof b === 'boolean' && a !== b;
    const event =
      [
        changes.intents.length
          ? changes.intents.length + (changes.intents.length === 1 ? ' order' : ' orders')
          : '',
        changes.accounts.length
          ? changes.accounts.length + (changes.accounts.length === 1 ? ' settlement' : ' settlements')
          : '',
        changes.funding?.length ? 'Funding' : '',
        split ? 'Signals differed' : '',
      ]
        .filter(Boolean)
        .join(' · ') || (changes.decisions.length ? 'Strategy checks' : 'Worker event');
    return { at, id, values, split, href: href(id), event: '#' + id + ' · ' + event };
  });
  const go = (i: number) => router.replace(points[i].href, { scroll: false });
  const actions = p ? Object.fromEntries(p.decisions.map((d) => [d.reference, describe(d, p, amount)])) : {};
  return (
    <main className="md-desk md-view di-page">
      <header className="di-header">
        <div>
          <strong>{chosen?.name ?? 'Private paper run'}</strong> {result?.market && ' · ' + result.market} ·
          Paper
          {owned && <> · <a href={'/arena?'+new URLSearchParams({workspace,run,selection:selection??'0'})}>Back to workspace</a></>}
        </div>
        <DecisionSource run={run} selection={selection} />
      </header>
      {error ? (
        <p role="alert">
          {error} <button onClick={() => retry((n) => n + 1)}>Retry</button>
        </p>
      ) : !result ? (
        <p>Loading worker evidence…</p>
      ) : (
        <>
          {p && (
            <DecisionNav
              steps={points}
              index={points.length - 1}
              packets
              prev={p.previousPacket ? href(p.previousPacket) : undefined}
              next={p.nextPacket ? href(p.nextPacket) : undefined}
              latest={sequence ? href() : undefined}
              caption={
                (sequence && Number(sequence) !== p.sequence
                  ? 'Loading · Showing packet '
                  : sequence
                    ? 'Packet '
                    : 'Latest event ') +
                p.sequence +
                ' · ' +
                new Date(p.at).toISOString().slice(0, 10)
              }
            />
          )}
          {p && chosen && (
            <PacketInspector
              key={p.sequence}
              packet={p}
              graph={result.graph}
              amount={amount}
              strategy={chosen}
              href={href}
              following={!sequence}
            />
          )}
          <div className="di-grid">
            {result.graph && p && (p.decisions.length > 0 || p.values) ? (
              <SignalGraph
                graph={result.graph}
                names={result.names}
                model={
                  p?.values
                    ? 'Worker readings'
                    : p?.decisions.length
                      ? 'Partial record · Saved inputs only'
                      : 'No signal checks recorded'
                }
                values={points.at(-1)?.values}
                hash={result.graphHash}
                previous={p?.previousValues ?? points.at(-2)?.values}
                selection={selection}
                actions={actions}
                timeline={p ? { points, index: points.length - 1, go } : undefined}
                onCompare={(ref) => {
                  query.set('selection', String(result.names.findIndex((n) => n.reference === ref)));
                  router.replace(href(sequence ? Number(sequence) : undefined), { scroll: false });
                }}
                splitTitle="Previous disagreement"
                findSplit={
                  !p.values
                    ? undefined
                    : () => {
                        const i = points.slice(0, -1).findLastIndex((point) => point.split);
                        return i < 0 ? undefined : () => go(i);
                      }
                }
              />
            ) : null}
            {book && (
              <aside className="di-book">
                <strong>Worker book</strong>
                <span>Phoenix · Slot {book.slot}</span>
                <BookLevels book={book} />
              </aside>
            )}
          </div>
          {p ? (
            <>
              {!!p.decisions.length && (
                <details className="di-detail" open={!result.graph}>
                  <summary>Strategy actions · {p.decisions.length}</summary>
                  {p.decisions.some(d => d.dispersionBps != null) && <small>Price dispersion from <CoinGeckoSource /></small>}
                  {p.decisions.length ? (
                    p.decisions.map((d, i) => (
                      <div className="dash-row" key={i}>
                        <strong>{name(d.reference)}</strong>
                        <span>{describe(d, p, amount)}</span>
                        <small>
                          {[
                            d.dispersionBps != null && d.dispersionBps.toFixed(2) + ' bps dispersion',
                            d.momentumBps != null && d.momentumBps.toFixed(2) + ' bps momentum',
                            d.bidDepthSharePct != null && d.bidDepthSharePct.toFixed(2) + '% bid depth',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </small>
                      </div>
                    ))
                  ) : (
                    <p>No decision on this packet.</p>
                  )}
                </details>
              )}
              {(p.intents.length > 0 || p.accounts.length > 0) && (
                <details className="di-detail">
                  <summary>All strategies · Execution on this packet</summary>
                  {p.intents.map((i) => (
                    <div className="dash-row" key={i.reference + i.orderId}>
                      <b>
                        {name(i.reference)} · {i.leg ?? i.side} #{i.orderId}
                      </b>
                      {i.arrivalAt != null && <span>Due {stamp(i.arrivalAt)}</span>}
                      <small>
                        {i.terms
                          ? amount(i.terms.requestedBaseLots) +
                            ' requested' +
                            (i.terms.limitPriceQuoteLotsPerUnit
                              ? ' · Limit $' + Number(i.terms.limitPriceQuoteLotsPerUnit) / 1e6
                              : '')
                          : i.lots && amount(i.lots) + ' requested'}
                      </small>
                    </div>
                  ))}
                  {p.accounts.map((f, i) => (
                    <div className="dash-row" key={i}>
                      <b>
                        {name(f.reference)} · {f.leg}
                        {f.orderId != null ? ' #' + f.orderId : ''}
                      </b>
                      <span>
                        {amount(f.filledBaseLots)} filled · ${(Number(f.quoteLots) / 1e6).toFixed(2)}
                      </span>
                      <small>
                        ${(Number(f.feeQuoteLots) / 1e6).toFixed(6)} fees · {stamp(f.at)}
                        {f.slot ? ' · slot ' + f.slot : ''}
                        {f.bookAgeMs != null ? ' · Book age ' + f.bookAgeMs + ' ms' : ''}
                        {f.positionBaseLots != null ? ' · Position ' + amount(f.positionBaseLots) : ''}{' '}
                        {f.reason}
                      </small>
                      {f.arrivalBook && (
                        <details>
                          <summary>Arrival book · available size</summary>
                          <BookLevels book={f.arrivalBook} />
                        </details>
                      )}
                    </div>
                  ))}
                </details>
              )}
            </>
          ) : (
            <p>Waiting for the worker’s first recorded packet.</p>
          )}
        </>
      )}
    </main>
  );
}
