import type { FundedOrder, FundedRoundWindow, PerpStrategySpec } from '@market-reps/arena-contract';
import type { parsePhoenixFunding } from './phoenix-funding-tape.ts';
import type { ContinuousMarketReplay, SimulatedMatch } from './strategy-evaluation.ts';

export const fundingReplayPolicy = 'phoenix-hourly-funding-single-capped-exit-v1';
type FundingHistory = ReturnType<typeof parsePhoenixFunding>;
type Order = { leg: 'entry' | 'exit'; decisionAt: number; arrivalAt: number; match?: SimulatedMatch };

export function encodeSimulatedFill(windowStartedAt: number, leg: Order['leg'], match: SimulatedMatch) {
  const { requestedBaseLots, filledBaseLots, notionalQuoteLots, feeQuoteLots, limitPriceQuoteLotsPerSol, ...marketEvidence } = match;
  return { windowStartedAt, leg, ...marketEvidence, requestedBaseLots: String(requestedBaseLots), filledBaseLots: String(filledBaseLots),
    notionalQuoteLots: String(notionalQuoteLots), feeQuoteLots: String(feeQuoteLots), limitPriceQuoteLotsPerSol: String(limitPriceQuoteLotsPerSol) };
}

export function runFundedReplay(market: ContinuousMarketReplay, execution: PerpStrategySpec, history: FundingHistory) {
  if (market.firstAt < history.from || market.firstAt >= market.endedAt || market.endedAt > history.through) {
    throw new Error('The funding interval must cover the replay from its first eligible decision through the last market observation.');
  }
  const decisions = [];
  const fills = [];
  const funding = [];
  const windows: FundedRoundWindow[] = [];
  const events = history.events.filter(event => event.at >= market.firstAt);
  let entryIndex = 0;
  let fundingIndex = 0;
  let position = 0n;
  let openCost = 0n;
  let realizedPricePnl = 0n;
  let tradingFees = 0n;
  let tradeCash = 0n;
  let paid = 0n;
  let received = 0n;
  let exitDueAt = Infinity;
  let lastFundingAt: number | undefined;
  let pending: Order | undefined;
  let closedPositions = 0;
  let entryAttempts = 0;
  let pricedEntries = 0;
  let partialEntries = 0;
  let zeroFillEntries = 0;
  let requestedEntry = 0n;
  let filledEntry = 0n;
  let failedExits = 0;
  let peakLeftover = 0n;
  let realizedPeak = 0n;
  let realizedDrawdown = 0n;
  const realizedNet = () => realizedPricePnl - tradingFees + received - paid;
  function observeRealized() {
    const net = realizedNet();
    if (net > realizedPeak) realizedPeak = net;
    if (realizedPeak - net > realizedDrawdown) realizedDrawdown = realizedPeak - net;
  }
  function observeExit() {
    if (position === 0n) closedPositions++;
    else {
      failedExits++;
      if (position > peakLeftover) peakLeftover = position;
    }
  }

  const through = history.through;
  for (let startAt = market.firstAt; startAt < through; startAt += market.windowMs) {
    const endAt = Math.min(startAt + market.windowMs, through);
    const openingPosition = position;
    const actions = [];
    let entryAttempted = false;
    let skippedEntrySignals = 0;
    let windowFunding = 0n;
    const orders: FundedOrder[] = [];
    const payments: FundedRoundWindow['funding'] = [];

    function submit(leg: Order['leg'], decisionAt: number) {
      const arrivalAt = decisionAt + execution.latencyMs;
      const match = market.matchOrder(leg === 'entry' ? 'buy' : 'sell', decisionAt, leg === 'exit' ? position : undefined);
      if (arrivalAt === lastFundingAt && match && match.filledBaseLots > 0n) {
        throw new Error('A simulated fill and a Phoenix funding event share a timestamp. Settlement ordering is ambiguous.');
      }
      pending = { leg, decisionAt, arrivalAt, match };
      actions.push({ at: decisionAt, action: leg + '-submitted', arrivalAt });
    }

    for (;;) {
      const nextEntry = market.entryTimes[entryIndex] ?? Infinity;
      const event = events[fundingIndex];
      const settlementAt = event?.at ?? Infinity;
      const arrivalAt = pending?.arrivalAt ?? Infinity;
      const at = Math.min(nextEntry, settlementAt, arrivalAt, exitDueAt);
      if (at >= endAt && (at !== through || endAt !== through)) break;

      if (event && settlementAt === at) {
        if (pending?.arrivalAt === at && pending.match && pending.match.filledBaseLots > 0n) {
          throw new Error('A simulated fill and a Phoenix funding event share a timestamp. Settlement ordering is ambiguous.');
        }
        const { fundingQuoteLotsPerBaseLot, ...published } = event;
        const payment = -position * fundingQuoteLotsPerBaseLot;
        if (payment < 0n) paid -= payment;
        else received += payment;
        windowFunding += payment;
        funding.push({ ...published, positionBaseLots: String(position), fundingQuoteLotsPerBaseLot: String(fundingQuoteLotsPerBaseLot),
          paymentQuoteLots: String(payment), cumulativeFundingQuoteLots: String(received - paid), outsideBookTape: at > market.endedAt });
        payments.push({ at, positionBaseLots: String(position), paymentQuoteLots: String(payment), outsideBookTape: at > market.endedAt });
        observeRealized();
        lastFundingAt = at;
        fundingIndex++;
      } else if (pending && arrivalAt === at) {
        const { leg, match, decisionAt, arrivalAt } = pending;
        pending = undefined;
        orders.push({ leg, decisionAt, arrivalAt, requestedBaseLots: match ? String(match.requestedBaseLots) : null,
          filledBaseLots: String(match?.filledBaseLots ?? 0n), feeQuoteLots: String(match?.feeQuoteLots ?? 0n),
          notionalQuoteLots: String(match?.notionalQuoteLots ?? 0n), slot: match?.slot ?? null, bookAgeMs: match?.bookAgeMs ?? null });
        if (leg === 'entry') {
          entryAttempts++;
          if (match) {
            pricedEntries++;
            requestedEntry += match.requestedBaseLots;
            filledEntry += match.filledBaseLots;
            if (match.filledBaseLots === 0n) zeroFillEntries++;
            else if (match.filledBaseLots < match.requestedBaseLots) partialEntries++;
          }
        }
        if (!match || match.filledBaseLots === 0n) {
          actions.push({ at, action: leg + '-unfilled', reason: match ? 'no-liquidity-within-cap' : 'no-usable-book-or-order-size' });
          if (leg === 'exit') observeExit();
          continue;
        }
        const { filledBaseLots, notionalQuoteLots, feeQuoteLots } = match;
        tradingFees += feeQuoteLots;
        if (leg === 'entry') {
          position += filledBaseLots;
          openCost += notionalQuoteLots;
          tradeCash -= notionalQuoteLots + feeQuoteLots;
          exitDueAt = at + execution.holdMs;
        } else {
          if (filledBaseLots > position) throw new Error('A simulated reduce-only exit exceeded inventory.');
          const closedCost = openCost * filledBaseLots / position;
          position -= filledBaseLots;
          openCost -= closedCost;
          realizedPricePnl += notionalQuoteLots - closedCost;
          tradeCash += notionalQuoteLots - feeQuoteLots;
          observeExit();
        }
        observeRealized();
        fills.push(encodeSimulatedFill(startAt, leg, match));
        actions.push({ at, action: leg + '-filled', positionBaseLots: String(position) });
      } else if (exitDueAt === at) {
        exitDueAt = Infinity;
        submit('exit', at);
      } else {
        entryIndex++;
        if (position || pending || entryAttempted || at + execution.latencyMs > through) skippedEntrySignals++;
        else {
          entryAttempted = true;
          submit('entry', at);
        }
      }
    }
    decisions.push({ startAt, endAt, openingPositionBaseLots: String(openingPosition), closingPositionBaseLots: String(position),
      fundingQuoteLots: String(windowFunding), skippedEntrySignals, actions,
      marketEvidence: startAt > market.endedAt ? 'outside-book-tape' : endAt > market.endedAt ? 'tape-ended-in-window' : 'within-book-tape' });
    windows.push({ startAt, endAt, openingPositionBaseLots: String(openingPosition), closingPositionBaseLots: String(position),
      skippedEntrySignals, orders, funding: payments, realizedNetQuoteLots: String(realizedNet()),
      ...(market.observations.get(startAt) ?? { coveredObservations: 0, ruleSkips: 0 }) });
  }
  const netFunding = received - paid;
  if (tradeCash + openCost !== realizedPricePnl - tradingFees ||
      funding.reduce((sum, event) => sum + BigInt(event.paymentQuoteLots), 0n) !== netFunding ||
      decisions.reduce((sum, window) => sum + BigInt(window.fundingQuoteLots), 0n) !== netFunding) {
    throw new Error('The funded replay ledgers do not reconcile.');
  }
  return {
    decisions, fills, funding,
    summary: { windows, closedPositions, entryAttempts, pricedEntries, partialEntries, zeroFillEntries,
      requestedEntryBaseLots: String(requestedEntry), filledEntryBaseLots: String(filledEntry), failedExits,
      peakLeftoverBaseLots: String(peakLeftover), realizedDrawdownQuoteLots: String(realizedDrawdown) },
    accounting: { bookTapeThrough: market.endedAt, accountedThrough: through, endingPositionBaseLots: String(position),
      openCostBasisQuoteLots: String(openCost), realizedPricePnlQuoteLots: String(realizedPricePnl), tradeCashQuoteLots: String(tradeCash),
      tradingFeesQuoteLots: String(tradingFees), fundingPaidQuoteLots: String(paid), fundingReceivedQuoteLots: String(received),
      netFundingQuoteLots: String(netFunding), realizedAfterFeesAndFundingQuoteLots: String(realizedPricePnl - tradingFees + netFunding),
      remainingExposureValuation: position > 0n ? 'unmarked' : 'flat' },
  };
}
