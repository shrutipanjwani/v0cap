import { crossVenueBasisMetric, labRulePayload, labVariantRef, marketBase, summarizeLabExecution } from '@market-reps/arena-contract';
import type { FundedRound, FundedRoundVariant, LabReport, PaperRunLedger, PrivateRounds, Thesis } from '@market-reps/arena-contract';

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const amount = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const rate = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
const date = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function marketCoverage(report: LabReport) {
  return `${report.windows.filter(window => window.observations > 0).length}/${report.windows.length} with shared data · ${report.comparableWindows} comparable`;
}

function summarize(report: LabReport, reference: string) {
  const fills = summarizeLabExecution(report, reference);
  const series = report.series.find(item => labVariantRef(item.draft) === reference);
  const decisions = report.windows.flatMap(window => window.decisions.filter(decision => labVariantRef(decision) === reference));
  return {
    entries: fills.pricedEntries,
    fill: fills.requestedSol > 0 ? `${amount.format(fills.filledSol)} / ${amount.format(fills.requestedSol)} ${marketBase(report.market)}` : 'No priced entries',
    remainder: fills.requestedSol > 0 ? `${amount.format(fills.requestedSol - fills.filledSol)} ${marketBase(report.market)}` : '–',
    fillRate: fills.requestedSol > 0 ? rate.format(fills.filledSol / fills.requestedSol) : '–',
    partials: fills.partialEntries,
    skips: decisions.filter(decision => decision.result === 'flat' && decision.conditionEvidence?.conditions.some(rule => !rule.passed)).length,
    unscored: decisions.filter(decision => decision.result === 'unscored').length,
    exposure: fills.filledSol > 0 ? `${amount.format(fills.maxResidualSol)} ${marketBase(report.market)}` : '–',
    pnl: series?.closed && series.netPnlUsd !== null ? money.format(series.netPnlUsd) : 'No scored trades',
  };
}

function summarizeLedger(ledger: PaperRunLedger | FundedRound, row: FundedRoundVariant) {
  const scale = Number(ledger.baseLotsPerSol);
  const requested = Number(row.requestedEntryBaseLots);
  const filled = Number(row.filledEntryBaseLots);
  const units = marketBase(ledger.market);
  const windows = row.windows.filter(window => window.startAt < ledger.bookTapeThrough);
  return {
    entries: row.pricedEntries,
    fill: requested ? `${amount.format(filled / scale)} / ${amount.format(requested / scale)} ${units}` : 'No priced entries',
    remainder: requested ? `${amount.format((requested - filled) / scale)} ${units}` : '–',
    fillRate: requested ? rate.format(filled / requested) : '–',
    partials: row.partialEntries,
    skips: windows.filter(window => window.ruleSkips > 0).length,
    unscored: windows.filter(window => !window.coveredObservations).length,
    exposure: filled ? `${amount.format(Number(row.peakLeftoverBaseLots) / scale)} ${units}` : '–',
    pnl: filled ? money.format(Number(row.realizedNetQuoteLots) / Number(ledger.quoteLotsPerUsd)) : 'No fills',
  };
}

export default function ForwardRoundSummary({ round, ledger, replay, notionalUsd }: {
  round: NonNullable<PrivateRounds['round']>;
  ledger: PaperRunLedger | FundedRound;
  replay: Thesis['replay'];
  notionalUsd: number;
}) {
  const prior = replay && replay.report.lockedAt <= round.lockedAt && replay.report.tapeId !== round.report.tapeId ? replay : undefined;
  const closed = ledger.variants[0].closedPositions;
  return <section className="round-changes forward-summary" aria-label="Forward round comparison">
    <h4>{prior ? 'What changed since the replay' : 'What filled in this round'}</h4>
    <p className="thesis-note">{money.format(round.execution.notionalUsd)} per paper entry · {round.execution.bookMaxAgeMs / 1000}s book freshness cutoff</p>
    <dl className="forward-coverage">
      {prior && <div><dt>Prior replay · {date(prior.report.startedAt)}</dt><dd>{marketCoverage(prior.report)}</dd></div>}
      <div><dt>Forward ledger · {date(round.report.startedAt)}</dt><dd>{closed} baseline {closed === 1 ? 'position' : 'positions'} closed</dd></div>
    </dl>
    {round.report.context.status === 'unavailable' && round.variants.some(variant =>
      variant.draft.conditions?.some(rule => rule.metric === crossVenueBasisMetric)) &&
      <p className="thesis-note">Rules requiring CoinGecko were blocked by missing data. Phoenix-only rules ran on their own inputs.</p>}
    {prior && round.execution.notionalUsd !== notionalUsd && <p className="thesis-note">The earlier replay used {money.format(notionalUsd)} per entry.</p>}
    <div className="forward-variants">
      {round.variants.map((variant, position) => {
        const reference = labVariantRef(variant.draft);
        const previous = prior?.variants.find(item => labVariantRef(item.draft) === reference);
        const sameRule = previous && JSON.stringify(labRulePayload(previous.draft, round.report.market)) === JSON.stringify(labRulePayload(variant.draft, round.report.market));
        const earlier = previous && prior ? summarize(prior.report, reference) : undefined;
        const fresh = summarizeLedger(ledger, ledger.variants[position]);
        const metrics = [
          ['Filled / requested', earlier?.fill, fresh.fill],
          ['Unfilled size', earlier?.remainder, fresh.remainder],
          ['Fill rate', earlier?.fillRate, fresh.fillRate],
          ['Priced entries', earlier?.entries, fresh.entries],
          ['Partial entries', earlier?.partials, fresh.partials],
          ['Windows skipped by a filter', earlier?.skips, fresh.skips],
          ['Unscored windows', earlier?.unscored, fresh.unscored],
          ['Peak leftover exposure', earlier?.exposure, fresh.exposure],
          ['Realized paper P&L', earlier?.pnl, fresh.pnl],
        ];
        return <article key={reference} className="forward-variant">
          <header><strong>v{position} · {variant.name}</strong>{prior && <span>{sameRule ? 'Same rule' : previous ? 'Rule changed' : 'New rule'}</span>}</header>
          <table aria-label={`${variant.name} replay versus forward round`}>
            <thead><tr><th scope="col">Measure</th>{prior && <th scope="col">Replay</th>}<th scope="col">Fresh round</th></tr></thead>
            <tbody>{metrics.map(([label, before, after]) => <tr key={label}>
              <th scope="row">{label}</th>{prior && <td>{before ?? '–'}</td>}<td>{after}</td>
            </tr>)}</tbody>
          </table>
        </article>;
      })}
    </div>
    <p className="thesis-note">The forward run carries open positions across windows. {ledger.protocol === 'v0cap-paper-run-v1' ? 'Funding is pending.' : 'Forward P&L includes reconciled funding.'} {prior && 'The prior replay is a window-by-window simulation before funding.'}</p>
  </section>;
}
