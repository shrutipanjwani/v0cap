'use client';
import type { PacketUpdate } from '@market-reps/arena-contract';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { utc } from './decision-nav';
import { dependencies, display, label as nodeLabel, unit } from './signal-graph';
import type { Result } from './decision-evidence';

const label = (key: string) => key.replace(/[-_]/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2');
const value = (v: unknown) =>
  v == null ? 'Unavailable' : typeof v === 'boolean' ? (v ? 'True' : 'False') : String(v);
const titles: Record<string, string> = {
  ack: 'Acknowledged',
  account: 'Account updated',
  intent: 'Order requested',
  execution: 'Execution',
  fill: 'Fill',
  cancelled: 'Cancelled',
  ended: 'Closed',
  rejected: 'Rejected',
  arrival: 'Arrival',
  settled: 'Settled',
};
const labels: Record<string, string> = {
  limitPriceQuoteLotsPerUnit: 'Limit price',
  capQuoteLots: 'Price cap',
  quoteLots: 'Turnover',
  feeQuoteLots: 'Fee',
  feeAtoms: 'Fee',
  turnoverAtoms: 'Turnover',
  paymentQuoteLots: 'Payment',
  bidDepthSharePct: 'Bid depth',
  positionBaseLots: 'Position',
  filledBaseLots: 'Filled',
  requestedBaseLots: 'Requested',
  releasedBaseLots: 'Released',
  acceptedBaseLots: 'Accepted',
};
type Amount = (s: string) => string;
function field(k: string, v: unknown, amount: Amount) {
  if (v == null) return 'Unavailable';
  if (/(At|Time|barEnd)$/.test(k) && Number.isSafeInteger(v) && Number(v) > 1e11) return utc(Number(v));
  if (
    [
      'limitPriceQuoteLotsPerUnit',
      'capQuoteLots',
      'quoteLots',
      'paymentQuoteLots',
      'feeQuoteLots',
      'feeAtoms',
      'turnoverAtoms',
    ].includes(k)
  )
    return '$' + (Number(v) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 6 });
  if (/BaseLots$/.test(k) || ['lots', 'requestedLots', 'filledLots', 'positionLots'].includes(k))
    return amount(String(v));
  if (k === 'reason') return label(String(v));
  if (typeof v === 'number') {
    const text = String(Number(v.toFixed(6)));
    if (k.endsWith('Bps')) return text + ' bps';
    if (k.endsWith('Pct')) return text + '%';
    if (k.endsWith('Ms')) return text + ' ms';
    if (k.endsWith('Usd')) return '$' + text;
    return text;
  }
  return value(v);
}
function Fields({ entry, amount }: { entry: PacketUpdate; amount: Amount }) {
  const keys = Object.entries(entry).filter(
    ([k, v]) =>
      v != null &&
      ![
        'reference',
        'at',
        'action',
        'eventId',
        'sequence',
        'receivedAt',
        'kind',
        'terms',
        'orderId',
        'node',
        'values',
        'title',
      ].includes(k),
  );
  return (
    <>
      <dl>
        {keys.map(([k, v]) => (
          <div key={k}>
            <dt>{labels[k] ?? label(k)}</dt>
            <dd>
              {typeof v === 'object' ? (
                <details>
                  <summary>{Array.isArray(v) ? v.length + ' items' : 'Details'}</summary>
                  <pre>{JSON.stringify(v, null, 2)}</pre>
                </details>
              ) : (
                field(k, v, amount)
              )}
            </dd>
          </div>
        ))}
      </dl>
      <details className="di-raw">
        <summary>Raw update</summary>
        <pre>{JSON.stringify(entry, null, 2)}</pre>
      </details>
    </>
  );
}
function stageSummary(s: PacketUpdate, amount: Amount) {
  const focus = [
    'side',
    'leg',
    'requestedBaseLots',
    'acceptedBaseLots',
    'filledBaseLots',
    'releasedBaseLots',
    'positionBaseLots',
    'feeQuoteLots',
    'filledLots',
    'feeAtoms',
    'reason',
  ];
  return focus
    .filter((k) => s[k] != null)
    .map((k) => (labels[k] ?? '') + ' ' + field(k, s[k], amount))
    .join(' · ');
}
type Packet = NonNullable<Result['packet']>;
export default function PacketInspector({
  packet: p,
  strategy,
  graph,
  amount,
  href,
  following,
}: {
  packet: Packet;
  strategy: Result['names'][number];
  graph: Result['graph'];
  amount: Amount;
  href: (seq: number) => string;
  following: boolean;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const current = useRef<HTMLButtonElement>(null);
  const updates: PacketUpdate[] = [...p.updates.filter((n) => n.action !== 'signal readings')];
  const nodes = new Map(graph?.nodes.map((n) => [n.id, n]));
  const relevant = new Set<string>();
  function visit(id: string) {
    if (relevant.has(id)) return;
    relevant.add(id);
    const n = nodes.get(id);
    if (n) dependencies(n).forEach(visit);
  }
  const output = graph?.outputs.find((o) => o.reference === strategy.reference);
  if (output) visit(output.entry);
  const signalRows = Object.entries(p.values ?? {})
    .filter(([id]) => !output || relevant.has(id))
    .map(([node, reading]) => {
      const n = nodes.get(node);
      const input = n?.op === 'threshold' ? nodes.get(n.input) : undefined;
      return {
        title: n ? (input ? nodeLabel(input) + ' ' : '') + nodeLabel(n) : label(node),
        at: p.at,
        action: 'signal',
        node,
        reading,
        ...(p.previousValues && node in p.previousValues ? { previous: p.previousValues[node] } : {}),
      };
    });
  const marker = updates.findIndex((e) => e.action === 'graph evaluated');
  const where = marker >= 0 ? marker : updates.findIndex((e) => e.action === 'intent' && e.leg !== 'exit');
  updates.splice(where < 0 ? updates.length : where, marker >= 0 ? 1 : 0, ...signalRows);
  const verdicts = p.decisions.filter((d) => d.reference === strategy.reference);
  for (const d of verdicts) updates.push({ ...d, at: p.at, action: 'Decision', reason: d.action });
  const initial = Number(params.get('update') ?? updates.length - 1);
  const [index, set] = useState(
    Number.isInteger(initial) && initial >= 0 && initial < updates.length ? initial : 0,
  );
  const entry = updates[index] ?? updates[0];
  const size = updates.length;
  const pinned = href(p.sequence);
  function pick(i: number) {
    if (i < 0 || i >= size) return;
    set(i);
    const url = pinned + '&update=' + i;
    if (following) router.replace(url, { scroll: false });
    else window.history.replaceState(null, '', url);
  }
  useEffect(() => {
    const b = current.current,
      box = b?.parentElement;
    if (
      box &&
      b &&
      (b.offsetTop < box.scrollTop || b.offsetTop + b.offsetHeight > box.scrollTop + box.clientHeight)
    )
      box.scrollTop = b.offsetTop - box.clientHeight / 2;
  }, [index, following]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.metaKey ||
        e.altKey ||
        e.ctrlKey ||
        e.shiftKey ||
        (e.target instanceof Element &&
          e.target.closest('input,textarea,select,[contenteditable=true],dialog,[role=slider]'))
      )
        return;
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        pick(index + (e.key === 'ArrowUp' ? -1 : 1));
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  const link = (seq: number | undefined, title: string) =>
    seq ? (
      <Link replace scroll={false} prefetch={false} href={href(seq)}>
        {title}
      </Link>
    ) : null;
  return (
    <section className="di-packets" aria-label="Packet inspector">
      <header>
        <b>{label(p.kind)}</b>
        <span>{size} updates</span>
        <div className="mk-spacer" />
        {link(p.previous, 'Previous event')}
        {link(p.next, 'Next event')}
        {link(p.previousOrder, 'Previous order')}
        {link(p.nextOrder, 'Next order')}
        {following && link(p.sequence, 'Pin packet')}
      </header>
      {entry && (
        <div className="di-updates">
          <div aria-label="Packet updates">
            {updates.map((u, i) => (
              <button
                key={i}
                ref={index === i ? current : undefined}
                aria-pressed={index === i}
                onClick={() => pick(i)}
              >
                <small>{String(i + 1).padStart(2, '0')}</small>
                <span>{u.action === 'signal' ? String(u.title) : (titles[u.action] ?? label(u.action))}</span>
                {u.action === 'signal' && (
                  <b>
                    {display(
                      u.reading as number | boolean | null,
                      nodes.has(String(u.node)) ? unit(nodes.get(String(u.node))!) : '',
                    )}
                  </b>
                )}
              </button>
            ))}
          </div>
          <section>
            <header>
              <b>{titles[entry.action] ?? label(entry.action)}</b>
              <span>{utc(entry.at)}</span>
            </header>
            <Fields entry={entry} amount={amount} />
          </section>
        </div>
      )}
      {p.indexing && <p>Indexing older orders. Earlier stages may still be missing.</p>}
      {p.orders.map((order) => (
        <details key={order.orderId} open={p.orders.length === 1}>
          <summary>
            Order #{order.orderId} · {order.stages.length} updates
          </summary>
          <ol>
            {order.stages.map((s, i) => (
              <li key={i}>
                <Link replace scroll={false} prefetch={false} href={href(s.sequence)}>
                  #{s.sequence} · {utc(s.at)}
                </Link>
                <div>
                  <details>
                    <summary>
                      {titles[s.action] ?? label(s.action)} <span>{stageSummary(s, amount)}</span>
                    </summary>
                    <Fields entry={s} amount={amount} />
                  </details>
                </div>
              </li>
            ))}
          </ol>
        </details>
      ))}
    </section>
  );
}
