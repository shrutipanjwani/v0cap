'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { decisionsDiverge } from '@market-reps/arena-contract';
import type { PairedDecision as Evidence, RecordedRound } from '@market-reps/arena-contract';
import PairedDecision from './paired-decision';
import { ReplayCurve } from './strategy-lab-chart';

type EventFilter = 'all' | 'divergence' | 'partial';
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const size = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC' });
const colors = ['#345b50', '#9c552f'];
const filters: { id: EventFilter; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'divergence', label: 'Divergences' }, { id: 'partial', label: 'Partial fills' },
];

function isDivergence({ sides: [left, right] }: Evidence) {
  return decisionsDiverge(left.decision, right.decision);
}

function hasPartial({ sides }: Evidence) {
  return sides.some(side => side.orders.some(({ fill }) => fill.filledSol > 0 && fill.filledSol < fill.requestedSol));
}

export default function RecordedRoundDemo({ round }: { round: RecordedRound }) {
  const [selected, setSelected] = useState(() => Math.max(0, round.comparisons.findIndex(pair => isDivergence(pair) && hasPartial(pair))));
  const [filter, setFilter] = useState<EventFilter>('all');
  const inspector = useRef<HTMLElement>(null);
  const rows = round.comparisons.map((pair, index) => ({ pair, index })).filter(({ pair }) =>
    filter === 'all' || (filter === 'divergence' ? isDivergence(pair) : hasPartial(pair)));

  function select(index: number, reveal: boolean) {
    setSelected(index);
    if (reveal && window.matchMedia('(max-width: 800px)').matches) {
      inspector.current?.focus({ preventScroll: true });
      inspector.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
  }

  return <section className="recorded-round" id="recorded-round" aria-labelledby="round-title">
    <header className="round-bar">
      <div><h2 id="round-title">{round.instrument.symbol}</h2><span>{round.instrument.venue} / Recorded round</span></div>
      <div className="round-meta"><span>{date.format(round.startedAt)} · {clock.format(round.startedAt)}–{clock.format(round.endedAt)} UTC</span>
        <span>{size.format(round.notionalUsd)} per entry</span></div>
    </header>
    <div className="round-desk">
      <div className="round-overview">
        <section className="round-compare" aria-label="Strategy comparison">
          <div className="compare-caption"><h3>Paper P&amp;L</h3><span>{round.comparableWindows} / {round.totalWindows} comparable windows</span></div>
          <table className="round-strategies">
            <thead><tr><th scope="col">Strategy</th><th scope="col">Net after fees</th><th scope="col">Drawdown</th><th scope="col">Closed</th></tr></thead>
            <tbody>{round.variants.map((variant, index) => <tr key={variant.name}>
              <th scope="row"><span className="series-key" style={{ backgroundColor: colors[index] }} />{variant.name}</th>
              <td className={!variant.fills ? 'round-quiet' : variant.netPnlUsd !== null && variant.netPnlUsd < 0 ? 'decision-block' : undefined}>
                {!variant.fills ? 'No trades' : variant.netPnlUsd === null ? 'Unscored' : money.format(variant.netPnlUsd)}</td>
              <td>{!variant.closed || variant.drawdownUsd === null ? '–' : money.format(variant.drawdownUsd)}</td>
              <td>{variant.closed}</td>
            </tr>)}</tbody>
          </table>
          <ReplayCurve series={round.variants.map((variant, index) => ({ reference: String(index), values: variant.cumulativeUsd,
            color: colors[index], dashed: !variant.fills }))} windows={round.totalWindows} visible={round.comparableWindows > 0}
            selected="0" index={selected} label="Cumulative paper P&L on comparable windows" onIndex={index => {
              setFilter('all');
              select(index, false);
            }} />
          <p className="round-note">Retrospective replay. P&amp;L covers comparable closed trades after modeled taker fees, before funding.</p>
        </section>
        <section className="decision-feed" aria-labelledby="feed-title">
          <div className="compare-caption"><h3 id="feed-title">Decisions</h3>
            <div className="event-filters" role="group" aria-label="Filter decisions">{filters.map(option =>
              <button key={option.id} type="button" aria-pressed={filter === option.id} onClick={() => {
                setFilter(option.id);
                const first = round.comparisons.findIndex(pair => option.id === 'divergence' ? isDivergence(pair) : hasPartial(pair));
                if (option.id !== 'all' && first >= 0) select(first, false);
              }}>{option.label}</button>)}</div></div>
          <ol className="decision-events">{rows.map(({ pair, index }) => <li key={pair.windowStartAt}>
            <button type="button" className="event-row" aria-pressed={selected === index} onClick={() => select(index, true)}>
              <time dateTime={new Date(pair.at ?? pair.windowStartAt).toISOString()}>{clock.format(pair.at ?? pair.windowStartAt)}</time>
              <span>Window {index + 1}</span>
              <span className="event-verdict">{isDivergence(pair) ? 'Divergence' : pair.at === null ? 'No shared data' : 'Same outcome'}{hasPartial(pair) && ' · Partial fill'}</span>
            </button>
          </li>)}</ol>
        </section>
      </div>
      <section id="decision-inspector" className="decision-inspector" ref={inspector} tabIndex={-1} aria-label="Decision inspector">
        <PairedDecision key={selected} pair={round.comparisons[selected]} instrument={round.instrument} notionalUsd={round.notionalUsd}
          context={round.context} action={<Link href="/workspace#saved-thesis">Test your own strategy</Link>} />
      </section>
    </div>
    <footer className="round-footer"><span>Recorded depth · {round.bookMaxAgeMs / 1000}s book freshness cutoff</span>
      <code title={round.tapeId}>Tape {round.tapeId.slice(0, 8)}</code></footer>
  </section>;
}
