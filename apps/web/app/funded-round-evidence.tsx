'use client';

import DecisionTraceViewer from './decision-trace';
import { useState } from 'react';
import { labMetrics, marketBase } from '@market-reps/arena-contract';
import type { FundedOrder, FundedRound, FundedRoundVariant, LabReport, PaperRunLedger, ThesisTrial } from '@market-reps/arena-contract';
import { labSeriesColor, ReplayCurve } from './strategy-lab-chart';

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const fundingDollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 });
const quantity = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
const time = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const unitValue = (lots: string, unit: string) => Number(lots) / Number(unit);
const missLabels: Record<NonNullable<FundedOrder['exitMiss']>['reason'], string> = {
  'outside-tape': 'The scheduled exit was outside the recorded book tape.',
  'book-gap': 'The Phoenix book feed was in a recorded gap.',
  'stale-book': 'The last Phoenix book exceeded the 1s cutoff.',
  'no-book': 'No Phoenix book had arrived.',
  'missing-midpoint': 'The exit could not be priced because the book had no two-sided midpoint.',
  'no-liquidity-within-cap': 'No bid liquidity was available inside the locked price cap.',
  'insufficient-depth': 'Bid depth inside the locked price cap ran out before the exit finished.',
};

export function fundedPnl(round: FundedRound | PaperRunLedger, row: FundedRoundVariant) {
  return Number(row.filledEntryBaseLots) ? dollars.format(unitValue(row.realizedNetQuoteLots, round.quoteLotsPerUsd)) : 'No fills';
}

export function fundedEntryFill(row: FundedRoundVariant) {
  return Number(row.requestedEntryBaseLots)
    ? percent.format(Number(row.filledEntryBaseLots) / Number(row.requestedEntryBaseLots))
    : 'No priced entries';
}

export function formatFundedExposure(round: FundedRound | PaperRunLedger, lots: string) {
  return quantity.format(unitValue(lots, round.baseLotsPerSol)) + ' ' + marketBase(round.market);
}

export default function FundedRoundEvidence({ evidence, report, variants, traceEndpoint, token }: {
  traceEndpoint: string;
  token: string;
  evidence: FundedRound | PaperRunLedger;
  report: LabReport;
  variants: ThesisTrial['variants'];
}) {
  const [selected, setSelected] = useState(0);
  const [index, setIndex] = useState(0);
  const active = evidence.variants[selected];
  const baseline = evidence.variants[0];
  const funded = evidence.protocol !== 'v0cap-paper-run-v1';
  const runLedgerId = funded ? evidence.runLedgerId : evidence.evidenceId;
  const visibleWindows = baseline.windows.flatMap((item, position) =>
    item.startAt <= evidence.bookTapeThrough || evidence.variants.some(row => row.windows[position].orders.length || row.windows[position].funding.length)
      ? [position] : []);
  const window = active.windows[visibleWindows[index]];
  const bookWindows = baseline.windows.filter(item => item.endAt <= evidence.bookTapeThrough).length;
  const usd = (lots: string) => dollars.format(unitValue(lots, evidence.quoteLotsPerUsd));
  const funding = (lots: string) => fundingDollars.format(unitValue(lots, evidence.quoteLotsPerUsd));
  const baseUnits = (lots: string) => formatFundedExposure(evidence, lots);
  const curve = evidence.variants.map((row, position) => ({ reference: row.reference,
    color: labSeriesColor(report, position), values: visibleWindows.map(point => unitValue(row.windows[point].realizedNetQuoteLots, evidence.quoteLotsPerUsd)) }));

  const tracePath = window && variants[selected]?.draft.kind === 'momentum' && report.windows.some(row => row.startAt === window.startAt)
    ? traceEndpoint + '?' + new URLSearchParams({ commitment: report.commitment, reference: active.reference, windowStartAt: String(window.startAt) })
    : undefined;

  return <div className="thesis-result">
    <div className="lab-meta"><strong>{funded ? 'Phoenix funding reconciled' : 'Paper run ledger'}</strong><span>{bookWindows} complete book {bookWindows === 1 ? 'window' : 'windows'} · 1s cutoff</span></div>
    {report.entryCutoffAt !== undefined && <p>Entries stop at {time(report.entryCutoffAt)}. Phoenix book recorded through {time(evidence.bookTapeThrough)} for scheduled exits.</p>}
    <p className="thesis-note">Realized paper P&amp;L includes modeled taker fees{funded ? ' and recorded Phoenix funding' : '. Funding is pending'}. Open inventory is shown in {marketBase(report.market)}.</p>
    <div className="thesis-series">
      {evidence.variants.map((row, position) => {
        const traded = Number(row.filledEntryBaseLots) > 0;
        const vsBaseline = BigInt(row.realizedNetQuoteLots) - BigInt(baseline.realizedNetQuoteLots);
        return <button type="button" className="thesis-choice" key={row.reference} aria-pressed={position === selected}
          style={{ borderLeftColor: curve[position].color }} onClick={() => setSelected(position)}>
          <strong>{variants[position].name}{position === 0 ? ' · Baseline' : ''}</strong>
          <span>{fundedPnl(evidence, row)}</span>
          {position > 0 && traded && Number(baseline.filledEntryBaseLots) > 0 && <small>{usd(String(vsBaseline))} vs baseline</small>}
          <small>{row.closedPositions} fully closed · {traded ? usd(row.realizedDrawdownQuoteLots) + ' realized drawdown' : row.entryAttempts ? 'No executable fills' :
            row.windows.some(window => window.coveredObservations > 0) ? 'Stayed flat' : 'Required data unavailable'}</small>
          <span className="thesis-fill-metric">{fundedEntryFill(row)}{row.pricedEntries > 0 && ' entry fill'}</span>
          {row.pricedEntries > 0 && <small>{baseUnits(row.filledEntryBaseLots)} of {baseUnits(row.requestedEntryBaseLots)} requested · {row.partialEntries} partial</small>}
          {funded && <small>{funding(row.fundingPaidQuoteLots)} funding paid · {funding(row.fundingReceivedQuoteLots)} received</small>}
          {traded && <small className={row.endingPositionBaseLots !== '0' ? 'thesis-exposure' : undefined}>
            {baseUnits(row.endingPositionBaseLots)} left open · {row.failedExits} incomplete {row.failedExits === 1 ? 'exit' : 'exits'}
          </small>}
        </button>;
      })}
    </div>
    <ReplayCurve series={curve} windows={visibleWindows.length} visible={true} selected={active.reference} endLabel="Last event window"
      index={index} onIndex={setIndex} label={funded ? 'Realized paper P&L after fees and Phoenix funding' : 'Realized paper P&L after fees'} />
    <label className="thesis-field">Inspect accounting window
      <select value={index} onChange={event => setIndex(Number(event.target.value))}>
        {visibleWindows.map((point, position) => {
          const item = active.windows[point];
          return <option key={item.startAt} value={position}>Window {point + 1} · {time(item.startAt)}{item.startAt > evidence.bookTapeThrough ? ' · After book tape' : ''}</option>;
        })}
      </select>
    </label>
    {window && <div className="thesis-window">
      <strong>{variants[selected].name} · {usd(window.realizedNetQuoteLots)} realized to date</strong>
      <p>Position {baseUnits(window.openingPositionBaseLots)} → {baseUnits(window.closingPositionBaseLots)}</p>
      {window.coveredObservations > 0 ? <p>{window.ruleSkips} base triggers rejected by added rules · {window.skippedEntrySignals} entry signals skipped by position or window limits</p>
        : <p>{window.startAt > evidence.bookTapeThrough ? 'This window carries settlement evidence.' : 'This rule had no usable observations in this window.'}</p>}
      {!!window.unavailableObservations && <p>{window.unavailableObservations} observations missing data required by this rule.</p>}
      {window.coveredObservations > 0 && !window.orders.length && !window.skippedEntrySignals && !window.ruleSkips &&
        <p>No entry met the frozen rule in this window.</p>}
      {window.blockedCondition && <ul aria-label="First blocked trigger">
        {window.blockedCondition.conditions.filter(rule => !rule.passed).map(rule => <li key={rule.metric + ':' + rule.lookbackMs + ':' + rule.operator}>
          {labMetrics[rule.metric].name} · {quantity.format(rule.observed)} {labMetrics[rule.metric].unit} · missed {rule.operator === 'gte' ? '≥' : '≤'} {rule.threshold}
        </li>)}
      </ul>}
      {tracePath && <DecisionTraceViewer key={tracePath} path={tracePath} token={token}
        anchor={window.orders.find(order => order.leg === 'entry')?.decisionAt ?? window.blockedCondition?.observedAt} />}
      {window.orders.map(order => <div className="thesis-order-fill" key={order.leg + ':' + order.arrivalAt}>
        <strong>{order.leg === 'entry' ? 'Entry' : 'Exit'} · {time(order.arrivalAt)}</strong>
        <p>{order.requestedBaseLots === null ? 'No usable book or order size at modeled arrival.'
          : <>{baseUnits(order.filledBaseLots)} of {baseUnits(order.requestedBaseLots)} filled · {usd(order.notionalQuoteLots)} executed · {usd(order.feeQuoteLots)} fee · {order.bookAgeMs}ms book age · slot {order.slot}</>}</p>
        {order.exitMiss ? <p className="thesis-exposure">{missLabels[order.exitMiss.reason]} {baseUnits(order.exitMiss.remainingBaseLots)} left open.
          {' '}{order.exitMiss.stage === 'pricing' ? 'Pricing' : 'Arrival'} · {time(order.exitMiss.at)}
          {order.exitMiss.lastBookAgeMs !== undefined && ` · ${order.exitMiss.lastBookAgeMs}ms last book age`}
          {order.exitMiss.limitUsd !== undefined && ` · ${dollars.format(order.exitMiss.limitUsd)} minimum sell price`}</p>
          : order.leg === 'exit' && order.requestedBaseLots === null && order.arrivalAt > evidence.bookTapeThrough &&
          <p className="thesis-exposure">The exit arrived {order.arrivalAt - evidence.bookTapeThrough}ms after the recorded book tape ended.</p>}
      </div>)}
      {window.funding.map(event => <div className="thesis-order-fill" key={event.at}>
        <strong>Phoenix funding · {time(event.at)}</strong>
        <p>{funding(event.paymentQuoteLots)} cash impact on {baseUnits(event.positionBaseLots)} held{event.outsideBookTape && ' · after the book tape ended'}</p>
      </div>)}
    </div>}
    <details className="evidence strategy-evidence">
      <summary>Run ledger evidence <span aria-hidden="true">+</span></summary>
      <div className="thesis-rules">
        <p>Captured book through {time(evidence.bookTapeThrough)} · Accounting through {time(evidence.accountedThrough)}</p>
        <p>Run ledger <code>{runLedgerId}</code></p>
        {funded && <p>Funding evidence <code>{evidence.evidenceId}</code><br />Funding source <code>{evidence.fundingSourceSha256}</code></p>}
        <p>Frozen rule <code>{active.ruleFingerprint}</code></p>
        <p>Ledger SHA-256<br /> Decisions <code>{active.decisionLedgerSha256}</code><br /> Fills <code>{active.fillLedgerSha256}</code><br /> Funding <code>{active.fundingLedgerSha256}</code></p>
      </div>
    </details>
  </div>;
}
