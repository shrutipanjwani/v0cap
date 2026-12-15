'use client';
import CoinGeckoSource from '../coingecko-source';
import { useRouter } from 'next/navigation';
import type { PhoenixSignalGraph } from '@market-reps/execution/phoenix';
import { labVariantRef, type TerminalSignalValues } from '@market-reps/arena-contract';
import { recorded, recordedEvents, currency } from '../recorded-discovery';
import PairedDecision from '../paired-decision';
import BookLevels from './book-levels';
import SignalGraph from './signal-graph';
import { DecisionNav, DecisionSource } from './decision-nav';

const windows = recorded.comparisons.filter((w) => w.at != null);
export default function RecordedSignals({
  decision,
  graph,
}: {
  decision?: string;
  graph?: PhoenixSignalGraph;
}) {
  const points = windows.map((pair) => {
    const values: TerminalSignalValues = {};
    // These windows predate per-node capture. Use only the saved checks and verdicts.
    graph?.outputs.forEach((output, i) => {
      const side = pair.sides[i];
      [output.base, ...output.conditions].forEach((id, j) => {
        const node = graph.nodes.find((n) => n.id === id);
        const reading = side.signals[j];
        if (
          node?.op !== 'threshold' ||
          !reading ||
          reading.threshold !== node.threshold ||
          reading.operator !== node.operator
        )
          return;
        values[node.input] = reading.observed;
        values[id] = reading.passed;
      });
      values[output.entry] = side.signalPass;
    });
    const [a, b] = pair.sides;
    const split = a.signalPass != null && b.signalPass != null && a.signalPass !== b.signalPass;
    return {
      at: pair.at!,
      id: pair.at!,
      values,
      split,
      href: '/terminal?view=signals&decision=' + pair.at,
      event: pair.sides
        .map(
          (s) =>
            s.variant.name +
            ' · ' +
            (s.decision.entry?.filledSol
              ? 'Filled'
              : s.decision.result === 'flat'
                ? 'Flat'
                : s.decision.result),
        )
        .join(' / '),
    };
  });

  const router = useRouter();
  const index = windows.findIndex(
    (w) => String(w.at) === (decision ?? String(recordedEvents[0]?.at ?? windows[0]?.at)),
  );
  const pair = windows[index];
  if (!pair || !graph)
    return (
      <main className="md-desk md-view">
        <a href="/terminal?view=signals">Decision unavailable. Open the SOL example</a>
      </main>
    );
  const go = (i: number) => router.replace(points[i].href, { scroll: false });
  const nextSplit = points.findIndex((p, i) => i > index && p.split);
  const actions = Object.fromEntries(
    pair.sides.map((s) => {
      const d = s.decision;
      const action = d.entry?.filledSol
        ? 'Bought ' +
          d.entry.filledSol.toLocaleString('en-US') +
          ' SOL' +
          (d.result === 'closed' && d.netPnlUsd != null
            ? ' · ' + currency(d.netPnlUsd) + ' net'
            : ' · ' + d.result)
        : d.result === 'flat'
          ? 'Stayed flat'
          : d.reason;
      return [labVariantRef(s.variant.draft), action];
    }),
  );
  return (
    <main className="md-desk md-view di-page">
      <header className="di-header">
        <div>
          <strong>SOL-PERP</strong> · SOL momentum · Public example
        </div>
        <DecisionSource />
      </header>
      <DecisionNav
        steps={points}
        index={index}
        caption={
          'Decision ' +
          (index + 1) +
          ' / ' +
          points.length +
          ' · ' +
          new Date(pair.at!).toISOString().slice(0, 10)
        }
      />
      <div className="di-grid">
        <SignalGraph
          graph={graph}
          values={points[index].values}
          previous={points[index - 1]?.values}
          actions={actions}
          timeline={{ points, index, go }}
          splitTitle="Next disagreement"
          findSplit={() => {
            const i = nextSplit >= 0 ? nextSplit : points.findIndex((p) => p.split);
            return i >= 0 && i !== index ? () => go(i) : undefined;
          }}
          model="Saved readings"
          names={pair.sides.map((s) => ({ name: s.variant.name, reference: labVariantRef(s.variant.draft) }))}
        />
        {pair.book && (
          <aside className="di-book">
            <strong>Decision book</strong>
            <span>Phoenix · Slot {pair.book.slot}</span>
            <BookLevels book={pair.book} />
            {recorded.context?.status === 'available' && (
              <p>
                <CoinGeckoSource /> snapshot · {new Date(recorded.context.receivedAt).toISOString().slice(11, 23)} UTC
              </p>
            )}
          </aside>
        )}
      </div>
      <details className="di-detail">
        <summary>Order arrivals, fills and fees</summary>
        {pair.sides.map(
          (s) =>
            s.orders.length > 0 && (
              <p key={s.variant.name}>
                {s.variant.name} ·{' '}
                {s.orders
                  .map(
                    (order) =>
                      (order.side === 'buy' ? 'Entry' : 'Exit') + ' fee $' + order.fill.feeUsd.toFixed(6),
                  )
                  .join(' · ')}
              </p>
            ),
        )}
        <PairedDecision
          key={pair.at}
          pair={pair}
          instrument={recorded.instrument}
          notionalUsd={recorded.notionalUsd}
          context={recorded.context}
        />
      </details>
    </main>
  );
}
