import { QUOTE_LOTS_PER_USD } from '@ellipsis-labs/rise';
import { labVariantRef, marketBase } from '@market-reps/arena-contract';
import type { FundedRound, FundedRoundVariant, FundedRoundWindow, PaperRunLedger, PrivateRounds, ThesisTrial } from '@market-reps/arena-contract';
import { document, ndjson, sha256 } from '@market-reps/execution';
import { isVerifiedPrivateRound } from './capital-readiness.ts';
import { exitTailMs } from './forward-protocol.ts';
import { FundingHistoryPending, phoenixFundingReadyAt } from './funded-round.ts';
import { runFundedReplay } from './funded-replay.ts';
import { fetchPhoenixFunding, parsePhoenixFunding } from './phoenix-funding-tape.ts';
import { loadStrategyLab } from './strategy-evaluation.ts';

const hourMs = 3_600_000;
type Market = Awaited<ReturnType<typeof loadStrategyLab>>;
type FundingHistory = ReturnType<typeof parsePhoenixFunding>;

function matchesTrial(trial: ThesisTrial, ledger: FundedRound | PaperRunLedger) {
  const { evidenceId, ...content } = ledger;
  return ledger.trialCommitment === trial.commitment && ledger.tapeId === trial.report?.tapeId &&
    ledger.market === trial.report?.market && Array.isArray(ledger.variants) && ledger.variants.length === trial.variants.length &&
    trial.variants.every((rule, index) => ledger.variants[index].reference === labVariantRef(rule.draft) &&
      ledger.variants[index].ruleFingerprint === rule.ruleFingerprint) && evidenceId === sha256(document(content));
}

export function matchesPaperRun(trial: ThesisTrial, ledger: PaperRunLedger) {
  return ledger.protocol === 'v0cap-paper-run-v1' && matchesTrial(trial, ledger);
}

export function matchesRunFunding(trial: ThesisTrial, ledger: PaperRunLedger, funded: FundedRound) {
  return funded.protocol === 'v0cap-funded-round-v2' && funded.runLedgerId === ledger.evidenceId &&
    matchesTrial(trial, funded) && ledger.variants.every((row, index) =>
      row.decisionLedgerSha256 === funded.variants[index].decisionLedgerSha256 &&
      row.fillLedgerSha256 === funded.variants[index].fillLedgerSha256);
}

export function createPaperRunLedger(trial: NonNullable<PrivateRounds['round']>, market: Market): PaperRunLedger {
  if (market.captureStartedAt < trial.lockedAt || market.tapeId !== trial.report.tapeId) {
    throw new Error('The market tape differs from the locked round.');
  }
  const drafts = trial.variants.map(rule => rule.draft);
  const bookTapeThrough = market.endedAt;
  const accountedThrough = Math.max(bookTapeThrough, (trial.report.entryCutoffAt ?? bookTapeThrough) + exitTailMs(trial.execution));
  const variants = trial.variants.map(rule => {
    const reference = labVariantRef(rule.draft);
    const marketReplay = market.continuous(drafts, reference, true);
    const { summary, accounting, decisions, fills } = runFundedReplay(marketReplay, trial.execution,
      { from: market.captureStartedAt, through: accountedThrough, events: [] }, true);
    return { reference, ruleFingerprint: rule.ruleFingerprint!, decisionLedgerSha256: sha256(ndjson(decisions)),
      fillLedgerSha256: sha256(ndjson(fills)), fundingLedgerSha256: sha256(''), ...summary,
      endingPositionBaseLots: accounting.endingPositionBaseLots, realizedNetQuoteLots: accounting.realizedAfterFeesAndFundingQuoteLots,
      tradingFeesQuoteLots: accounting.tradingFeesQuoteLots, fundingPaidQuoteLots: '0', fundingReceivedQuoteLots: '0' };
  });
  const content = { protocol: 'v0cap-paper-run-v1' as const, market: trial.report.market, trialCommitment: trial.commitment,
    tapeId: market.tapeId, captureStartedAt: market.captureStartedAt, bookTapeThrough, accountedThrough,
    windowMs: trial.report.windowMs, quoteLotsPerUsd: String(QUOTE_LOTS_PER_USD),
    baseLotsPerSol: String(10n ** BigInt(market.rules.baseLotsDecimals)), variants };
  return { ...content, evidenceId: sha256(document(content)) };
}

export async function rebuildPaperRun(folder: string, trial: ThesisTrial) {
  if (!isVerifiedPrivateRound(trial)) throw new Error('A verified completed forward round is required.');
  const market = await loadStrategyLab(folder, trial.execution, trial.execution.marketRules, trial.execution.market, trial.report.entryCutoffAt);
  const archived = market.evaluate(trial.variants.map(rule => rule.draft), trial.commitment, trial.lockedAt,
    undefined, undefined, trial.report.protocol === 'strategy-lab-replay-v2');
  if (document(archived) !== document(trial.report)) throw new Error('The book and signal tape do not reproduce the archived round.');
  return createPaperRunLedger(trial, market);
}

function accountVariant(row: FundedRoundVariant, ledger: PaperRunLedger, history: FundingHistory): FundedRoundVariant {
  const events = history.events.filter(event => event.at >= row.windows[0].startAt);
  let eventIndex = 0;
  let windowIndex = 0;
  let position = 0n;
  let tradeNet = 0n;
  let paid = 0n;
  let received = 0n;
  let peak = 0n;
  let drawdown = 0n;
  const windows: FundedRoundWindow[] = [];
  const payments: FundedRoundWindow['funding'] = [];
  const net = () => tradeNet + received - paid;
  function observe() {
    const value = net();
    if (value > peak) peak = value;
    if (peak - value > drawdown) drawdown = peak - value;
  }
  function applyFunding(window: FundedRoundWindow) {
    const event = events[eventIndex++];
    const payment = -position * event.fundingQuoteLotsPerBaseLot;
    if (payment < 0n) paid -= payment;
    else received += payment;
    const recorded = { at: event.at, positionBaseLots: String(position), paymentQuoteLots: String(payment),
      outsideBookTape: event.at > ledger.bookTapeThrough };
    window.funding.push(recorded);
    payments.push(recorded);
    observe();
  }

  for (let startAt = row.windows[0].startAt; startAt < history.through; startAt += ledger.windowMs) {
    const endAt = Math.min(startAt + ledger.windowMs, history.through);
    const recorded = row.windows[windowIndex++];
    const window: FundedRoundWindow = recorded ? { ...recorded, endAt, funding: [] } :
      { startAt, endAt, coveredObservations: 0, ruleSkips: 0, skippedEntrySignals: 0, orders: [], funding: [],
        openingPositionBaseLots: String(position), closingPositionBaseLots: String(position), realizedNetQuoteLots: '0' };
    if (window.startAt !== startAt || BigInt(window.openingPositionBaseLots) !== position) {
      throw new Error('The paper ledger position does not reconcile at the start of the window.');
    }
    for (const order of window.orders) {
      const filled = BigInt(order.filledBaseLots);
      while (eventIndex < events.length && events[eventIndex].at <= order.arrivalAt) {
        if (events[eventIndex].at === order.arrivalAt && filled > 0n) throw new Error('A fill and funding settlement share a timestamp.');
        applyFunding(window);
      }
      if (!filled) continue;
      position += order.leg === 'entry' ? filled : -filled;
      tradeNet = BigInt(order.realizedAfterFeesQuoteLots!);
      observe();
    }
    while (eventIndex < events.length && (events[eventIndex].at < endAt ||
      endAt === history.through && events[eventIndex].at === endAt)) applyFunding(window);
    if (BigInt(window.closingPositionBaseLots) !== position) throw new Error('The paper ledger position does not reconcile at the end of the window.');
    windows.push({ ...window, realizedNetQuoteLots: String(net()) });
  }
  if (position !== BigInt(row.endingPositionBaseLots) || tradeNet !== BigInt(row.realizedNetQuoteLots) || eventIndex !== events.length) {
    throw new Error('The funding overlay does not reconcile with the frozen paper ledger.');
  }
  return { ...row, windows, realizedNetQuoteLots: String(net()), realizedDrawdownQuoteLots: String(drawdown),
    fundingPaidQuoteLots: String(paid), fundingReceivedQuoteLots: String(received), fundingLedgerSha256: sha256(ndjson(payments)) };
}

export async function reconcilePaperRunLedger(trial: ThesisTrial, ledger: PaperRunLedger, raw?: string) {
  if (!matchesPaperRun(trial, ledger)) throw new Error('Funding requires the frozen paper run ledger.');
  const readyAt = phoenixFundingReadyAt(ledger.bookTapeThrough);
  const settlementAt = readyAt - hourMs;
  const through = settlementAt + 60_000;
  if (raw === undefined && Date.now() < readyAt) throw new FundingHistoryPending(readyAt);
  const symbol = marketBase(ledger.market);
  const fundingRaw = raw ?? await fetchPhoenixFunding(ledger.captureStartedAt, through, symbol);
  const decimals = ledger.baseLotsPerSol.length - 1;
  const history = parsePhoenixFunding(fundingRaw, decimals, symbol);
  if (history.from > ledger.captureStartedAt || history.through !== through || ledger.accountedThrough > through ||
      !history.events.some(event => event.at >= settlementAt && event.at <= through)) {
    throw new Error('Funding history does not cover the frozen paper run and its next settlement hour.');
  }
  const content = { protocol: 'v0cap-funded-round-v2' as const, runLedgerId: ledger.evidenceId, market: ledger.market,
    trialCommitment: ledger.trialCommitment, tapeId: ledger.tapeId, fundingSourceSha256: sha256(fundingRaw),
    bookTapeThrough: ledger.bookTapeThrough, accountedThrough: through, quoteLotsPerUsd: ledger.quoteLotsPerUsd,
    baseLotsPerSol: ledger.baseLotsPerSol, variants: ledger.variants.map(row => accountVariant(row, ledger, history)) };
  return { evidence: { ...content, evidenceId: sha256(document(content)) }, fundingRaw };
}
