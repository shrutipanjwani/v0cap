import type { FundedOrder, FundedRoundWindow, PerpStrategySpec } from '@market-reps/arena-contract';
import { startDirectionalLoop } from '@market-reps/execution';
import type { DirectionalEvent, DirectionalIntent, DirectionalLeg } from '@market-reps/execution';
import { quoteUsd } from '@market-reps/execution/phoenix';
import type { parsePhoenixFunding } from './phoenix-funding-tape.ts';
import type { ContinuousMarketReplay, SimulatedMatch } from './strategy-evaluation.ts';

export const fundingReplayPolicy = 'phoenix-hourly-funding-single-capped-exit-v1';
type FundingHistory = ReturnType<typeof parsePhoenixFunding>;
export function encodeSimulatedFill(windowStartedAt: number, leg: DirectionalLeg, match: SimulatedMatch) {
  const { requestedBaseLots, filledBaseLots, notionalQuoteLots, feeQuoteLots, limitPriceQuoteLotsPerSol, ...marketEvidence } = match;
  return { windowStartedAt, leg, ...marketEvidence, requestedBaseLots: String(requestedBaseLots), filledBaseLots: String(filledBaseLots),
    notionalQuoteLots: String(notionalQuoteLots), feeQuoteLots: String(feeQuoteLots), limitPriceQuoteLotsPerSol: String(limitPriceQuoteLotsPerSol) };
}

export function runFundedReplay(market: ContinuousMarketReplay, execution: PerpStrategySpec, history: FundingHistory, checkpoints = false,
  onTransition?: (at: number, result: ReturnType<ReturnType<typeof startDirectionalLoop>['ingest']>) => void) {
  if (market.firstAt < history.from || market.firstAt >= market.endedAt || market.endedAt > history.through) {
    throw new Error('The funding interval must cover the replay from its first eligible decision through the last market observation.');
  }
  const decisions = [];
  const fills = [];
  const funding = [];
  const windows: FundedRoundWindow[] = [];
  const events = history.events.filter(event => event.at >= market.firstAt);
  const engine = startDirectionalLoop(market.firstAt, { ...execution, entryCutoffAt: market.entryCutoffAt }, market.priceOrder);
  function dispatch(event: DirectionalEvent, at: number) {
    const result = engine.ingest(engine.next(event, at));
    onTransition?.(at, result);
    return result;
  }
  let entryIndex = 0;
  let fundingIndex = 0;
  let openCost = 0n;
  let realizedPricePnl = 0n;
  let tradingFees = 0n;
  let tradeCash = 0n;
  let paid = 0n;
  let received = 0n;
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
    const position = engine.position;
    if (position === 0n) closedPositions++;
    else {
      failedExits++;
      if (position > peakLeftover) peakLeftover = position;
    }
  }

  const through = history.through;
  for (let startAt = market.firstAt; startAt < through; startAt += market.windowMs) {
    const endAt = Math.min(startAt + market.windowMs, through);
    const openingPosition = engine.position;
    const actions = [];
    let skippedEntrySignals = 0;
    let windowFunding = 0n;
    const orders: FundedOrder[] = [];
    const payments: FundedRoundWindow['funding'] = [];

    function matchArrival({ leg, decisionAt, arrivalAt, terms }: DirectionalIntent) {
      const position = engine.position;
      let exitMiss: FundedOrder['exitMiss'];
      const recordMiss = leg === 'exit' && market.entryCutoffAt !== undefined;
      const match = market.matchOrder(leg === 'entry' ? 'buy' : 'sell', decisionAt, leg === 'exit' ? position : undefined, recordMiss ? order => {
        exitMiss = { reason: order.reason, stage: order.stage, at: order.at, remainingBaseLots: String(position),
          ...(order.lastBook && { lastBookAgeMs: order.lastBook.ageMs }), ...(order.limitUsd !== null && { limitUsd: order.limitUsd }) };
      } : undefined);
      if (recordMiss && match && match.filledBaseLots < position) {
        exitMiss = { reason: match.filledBaseLots === 0n ? 'no-liquidity-within-cap' : 'insufficient-depth', stage: 'arrival',
          at: arrivalAt, remainingBaseLots: String(position - match.filledBaseLots), lastBookAgeMs: match.bookAgeMs,
          limitUsd: quoteUsd(match.limitPriceQuoteLotsPerSol) };
      }
      if (match && (String(match.requestedBaseLots) !== terms?.requestedBaseLots ||
          String(match.limitPriceQuoteLotsPerSol) !== terms.limitPriceQuoteLotsPerUnit)) throw new Error('The directional fill differs from its frozen intent.');
      return { match, exitMiss };
    }

    for (;;) {
      const nextEntry = market.entryTimes[entryIndex] ?? Infinity;
      const event = events[fundingIndex];
      const settlementAt = event?.at ?? Infinity;
      const arrivalAt = engine.nextArrivalAt;
      const exitDueAt = engine.exitDueAt;
      const at = Math.min(nextEntry, settlementAt, arrivalAt, exitDueAt);
      if (at >= endAt && (at !== through || endAt !== through)) break;

      if (event && settlementAt === at) {
        const { fundingQuoteLotsPerBaseLot, ...published } = event;
        const result = dispatch({ kind: 'funding', effectiveAt: at, rateQuoteLotsPerBaseLot: String(fundingQuoteLotsPerBaseLot) }, at);
        if (result.kind !== 'funding') throw new Error('Funding did not reach the directional loop.');
        const { position, payment } = result;
        if (payment < 0n) paid -= payment;
        else received += payment;
        windowFunding += payment;
        funding.push({ ...published, positionBaseLots: String(position), fundingQuoteLotsPerBaseLot: String(fundingQuoteLotsPerBaseLot),
          paymentQuoteLots: String(payment), cumulativeFundingQuoteLots: String(received - paid), outsideBookTape: at > market.endedAt });
        payments.push({ at, positionBaseLots: String(position), paymentQuoteLots: String(payment), outsideBookTape: at > market.endedAt });
        observeRealized();
        fundingIndex++;
      } else if (arrivalAt === at) {
        const arrival = dispatch({ kind: 'timer', action: 'arrival' }, at);
        if (arrival.kind !== 'arrival') throw new Error('Arrival did not reach the directional loop.');
        const { leg, decisionAt, orderId } = arrival.intent;
        const { match, exitMiss } = matchArrival(arrival.intent);
        const account = dispatch({ kind: 'account', orderId, filledBaseLots: String(match?.filledBaseLots ?? 0n) }, at);
        if (account.kind !== 'account') throw new Error('Paper account fill did not reach the directional loop.');
        const order: FundedOrder = { leg, decisionAt, arrivalAt, requestedBaseLots: match ? String(match.requestedBaseLots) : null,
          filledBaseLots: String(match?.filledBaseLots ?? 0n), feeQuoteLots: String(match?.feeQuoteLots ?? 0n),
          notionalQuoteLots: String(match?.notionalQuoteLots ?? 0n), slot: match?.slot ?? null, bookAgeMs: match?.bookAgeMs ?? null,
          ...(exitMiss && { exitMiss }) };
        orders.push(order);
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
          actions.push({ at, action: leg + '-unfilled', reason: exitMiss?.reason ?? (match ? 'no-liquidity-within-cap' : 'no-usable-book-or-order-size') });
          if (leg === 'exit') observeExit();
          continue;
        }
        const { filledBaseLots, notionalQuoteLots, feeQuoteLots } = match;
        tradingFees += feeQuoteLots;
        if (leg === 'entry') {
          openCost += notionalQuoteLots;
          tradeCash -= notionalQuoteLots + feeQuoteLots;
        } else {
          const closedCost = openCost * filledBaseLots / account.before;
          openCost -= closedCost;
          realizedPricePnl += notionalQuoteLots - closedCost;
          tradeCash += notionalQuoteLots - feeQuoteLots;
          observeExit();
        }
        observeRealized();
        if (checkpoints) order.realizedAfterFeesQuoteLots = String(realizedNet());
        fills.push(encodeSimulatedFill(startAt, leg, match));
        actions.push({ at, action: leg + '-filled', positionBaseLots: String(account.after) });
      } else if (exitDueAt === at) {
        const outcome = dispatch({ kind: 'timer', action: 'exit' }, at);
        if (outcome.kind !== 'intent') throw new Error('Exit timer did not reach the directional loop.');
        actions.push({ at, action: 'exit-submitted', arrivalAt: outcome.intent.arrivalAt });
      } else {
        entryIndex++;
        const outcome = at + execution.latencyMs > through ? undefined : dispatch({ kind: 'market', windowAt: startAt }, at);
        if (outcome?.kind === 'intent') actions.push({ at, action: 'entry-submitted', arrivalAt: outcome.intent.arrivalAt });
        else skippedEntrySignals++;
      }
    }
    const position = engine.position;
    decisions.push({ startAt, endAt, openingPositionBaseLots: String(openingPosition), closingPositionBaseLots: String(position),
      fundingQuoteLots: String(windowFunding), skippedEntrySignals, actions,
      marketEvidence: startAt > market.endedAt ? 'outside-book-tape' : endAt > market.endedAt ? 'tape-ended-in-window' : 'within-book-tape' });
    windows.push({ startAt, endAt, openingPositionBaseLots: String(openingPosition), closingPositionBaseLots: String(position),
      skippedEntrySignals, orders, funding: payments, realizedNetQuoteLots: String(realizedNet()),
      ...(market.observations.get(startAt) ?? { coveredObservations: 0, ruleSkips: 0 }) });
  }
  const position = engine.position;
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
