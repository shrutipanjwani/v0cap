import { baseUnitsToBaseLotsWithMarketParams, usdToQuoteLots } from '@ellipsis-labs/rise';
import { createOrderJournal } from '../order-journal.ts';
import { decideMakerOrders, recordMakerIntents, recordPaperOrderEvent } from './maker-orders.ts';
import type { MakerOrderIntent } from './maker-orders.ts';
import type { QuoteLifecycleEvent } from '../order-evidence.ts';
import type { OrderIntent, OrderSide } from '../strategy.ts';
import { midpoint } from './displayed-fill.ts';
import { makerPublicPrint, makerQueueFill } from './maker-matching.ts';
import { legacyPaperPilotPolicy, makerPolicy, marketPaperPilotPolicy, paperPilotPolicy } from './maker-policy.ts';
import { isPhoenixSymbol, parseBookSnapshot } from './market.ts';
import type { BookSnapshot, PhoenixMakerRules, PhoenixPrint } from './market.ts';
import type { MakerDecisionFn } from './maker-program.ts';
import { makerQuoter } from './quoter.ts';

export type MakerEvent =
  | { kind: 'book'; at: number; book: BookSnapshot }
  | { kind: 'fills'; at: number; fills: PhoenixPrint[] }
  | { kind: 'ready' | 'pulse' | 'fill-gap' | 'book-gap' | 'timer' | 'end'; at: number };

export type MakerQueueModel = 'displayed-depth' | 'zero-queue' | 'trade-through';

export function parseMakerEvent(line: string): MakerEvent {
  const row = JSON.parse(line) as MakerEvent;
  if (!row || !['book', 'fills', 'ready', 'pulse', 'fill-gap', 'book-gap', 'timer', 'end'].includes(row.kind)) {
    throw new Error('Unknown maker shadow packet.');
  }
  if (row.kind === 'book' && !parseBookSnapshot(row.book as unknown as Record<string, unknown>)) {
    throw new Error('Invalid maker shadow book.');
  }
  if (row.kind === 'fills' && (!Array.isArray(row.fills) || row.fills.some(trade => !Number.isSafeInteger(trade.eventAt) ||
      trade.eventAt <= 0 || !trade.signature || !Number.isFinite(trade.takerBase) || !Number.isFinite(trade.takerQuote) ||
      !trade.takerBase || !trade.takerQuote || Math.sign(trade.takerBase) === Math.sign(trade.takerQuote)))) {
    throw new Error('Invalid maker shadow trade.');
  }
  return row;
}

type IdentifiedIntent = OrderIntent & { clientOrderId: string; lastValidSlot?: number };
type Resting = { id: number; acceptedAt: number; order: IdentifiedIntent; ahead: bigint };
const min = (a: bigint, b: bigint) => a < b ? a : b;
const max = (a: bigint, b: bigint) => a > b ? a : b;
const summarizeOrder = ({ side, policy, baseLots, limitPriceQuoteLotsPerSol }: OrderIntent) =>
  ({ side, policy, baseLots: String(baseLots), limitPriceQuoteLotsPerSol: String(limitPriceQuoteLotsPerSol) });

export function createMakerShadow(rules: PhoenixMakerRules, namespace = 'SOL-PERP',
  policy: typeof makerPolicy | typeof legacyPaperPilotPolicy | typeof paperPilotPolicy | typeof marketPaperPilotPolicy = makerPolicy,
  { queueModel = 'displayed-depth', quoteNotBefore = 0, budget, gapsBeforeTimers = false, frozenDecision }: {
    frozenDecision?: MakerDecisionFn; queueModel?: MakerQueueModel; quoteNotBefore?: number; budget?: { quoteUsd: number; inventoryUsd: number }; gapsBeforeTimers?: boolean;
  } = {}) {
  const scale = 10n ** BigInt(rules.baseLotsDecimals);
  const tick = BigInt(rules.tickSize) * scale;
  if (!isPhoenixSymbol(rules.symbol) || tick <= 0n) throw new Error('The shadow quoter requires valid Phoenix market rules.');
  const inventoryCap = BigInt(policy.maxInventoryBaseLots);
  const inventoryBudget = budget ? usdToQuoteLots(budget.inventoryUsd) * scale : undefined;
  const openCapacity = (order: OrderIntent) => {
    const cap = inventoryBudget === undefined ? inventoryCap : min(inventoryCap, inventoryBudget / order.limitPriceQuoteLotsPerSol);
    return max(0n, order.side === 'buy' ? cap - journal.position : cap + journal.position);
  };
  const strategy = makerQuoter(tick, BigInt(policy.quoteBaseLots), inventoryCap, budget && { ...budget, baseLotsDecimals: rules.baseLotsDecimals });
  const paperPilot = policy.version !== makerPolicy.version;
  if (paperPilot && policy.version !== marketPaperPilotPolicy.version && (rules.symbol !== 'SOL' || rules.baseLotsDecimals !== 2)) {
    throw new Error('The legacy paper pilot needs one SOL base lot to equal 0.01 SOL.');
  }
  const decisions: unknown[] = [];
  const observed: unknown[] = [];
  const lifecycle: QuoteLifecycleEvent[] = [];
  const quotes = new Map<OrderSide, Resting>();
  const seenTransactions = new Set<string>();
  let latestBook: Extract<MakerEvent, { kind: 'book' }> | undefined;
  let pending: { at: number; orders: IdentifiedIntent[] } | undefined;
  let lastAt = 0;
  let feedAt: number | undefined;
  let lastDecisionAt = -Infinity;
  const journal = createOrderJournal();
  let peakPosition = 0n;
  let quoteId = 0;
  let publicPrints = 0;
  let repeatedPrints = 0;
  let unsupportedPrints = 0;
  let atPricePrints = 0;
  let throughPrints = 0;
  let ambiguousTiming = 0;
  let modeledFills = 0;
  let eligiblePrintLots = 0n;
  let noQueueLots = 0n;
  let modeledLots = 0n;
  let ended = false;

  function fresh(at: number) {
    return latestBook && at - latestBook.at <= policy.bookMaxAgeMs &&
      feedAt !== undefined && at - feedAt <= policy.feedMaxIdleMs;
  }

  function withdraw(at: number, reason: string) {
    if (quotes.size || pending) decisions.push({ at, action: 'withdraw', reason, quotes: [...quotes.values()].map(row => row.id) });
    for (const quote of quotes.values()) endOrder(at, quote.order, reason);
    for (const order of pending?.orders ?? []) endOrder(at, order, reason);
    quotes.clear();
    pending = undefined;
  }

  function observe(event: Exclude<QuoteLifecycleEvent, MakerOrderIntent>) {
    recordPaperOrderEvent(journal, event, lifecycle.length);
    lifecycle.push(event);
  }

  function endOrder(at: number, order: IdentifiedIntent, reason: string) {
    observe({ kind: 'paper-ended', at, clientOrderId: order.clientOrderId, reason });
  }

  function activate(at: number, orders: IdentifiedIntent[]) {
    const book = latestBook!.book;
    const replaced = [...quotes.values()].map(row => row.id);
    for (const quote of quotes.values()) endOrder(at, quote.order, 'replaced');
    quotes.clear();
    const accepted = [];
    const rejected = [];
    function canPost(order: IdentifiedIntent) {
      const opposite = order.side === 'buy' ? book.asks[0] : book.bids[0];
      const limit = order.limitPriceQuoteLotsPerSol;
      return opposite && limit % tick === 0n && (order.side === 'buy' ? limit < usdToQuoteLots(opposite[0]) : limit > usdToQuoteLots(opposite[0])) &&
        (order.lastValidSlot === undefined || book.slot <= order.lastValidSlot);
    }
    const pairRejected = paperPilot && orders.some(order => !canPost(order));
    for (const order of orders) {
      const { side, limitPriceQuoteLotsPerSol: limit } = order;
      if (pairRejected || !canPost(order)) {
        rejected.push(summarizeOrder(order));
        endOrder(at, order, 'post-only-rejected');
        continue;
      }
      const levels = side === 'buy' ? book.bids : book.asks;
      const displayed = levels.find(([price]) => usdToQuoteLots(price) === limit);
      const ahead = displayed && queueModel !== 'zero-queue' ? baseUnitsToBaseLotsWithMarketParams(displayed[1], rules) : 0n;
      const remaining = min(openCapacity(order), order.baseLots);
      if (remaining <= 0n) { endOrder(at, order, 'inventory-limit'); continue; }
      const quote = { id: ++quoteId, acceptedAt: at, order, ahead };
      quotes.set(side, quote);
      observe({ kind: 'paper-accepted', at, clientOrderId: order.clientOrderId, paperQuoteId: quote.id, acceptedBaseLots: String(remaining) });
      accepted.push({ ...summarizeOrder({ ...order, baseLots: remaining }), id: quote.id, aheadBaseLots: String(ahead) });
    }
    decisions.push({ at, action: 'paper-activation', bookSlot: book.slot, bookAgeMs: at - latestBook!.at, replaced, accepted, rejected });
  }

  function advance(at: number, slot = latestBook?.book.slot) {
    if (pending && pending.at <= at) {
      const { at: due, orders } = pending;
      pending = undefined;
      if (fresh(due)) activate(due, orders);
      else {
        decisions.push({ at: due, action: 'drop-intents', reason: 'stale-market-data' });
        for (const order of orders) endOrder(due, order, 'stale-market-data');
      }
    }
    if (!fresh(at)) withdraw(at, 'stale-market-data');
    for (const [side, quote] of quotes) if (quote.order.lastValidSlot === undefined ? at - quote.acceptedAt >= policy.expireMs :
      slot !== undefined && slot > quote.order.lastValidSlot) {
      quotes.delete(side);
      decisions.push({ at, action: 'expire', id: quote.id });
      endOrder(at, quote.order, 'expired');
    }
  }

  function measure(trade: PhoenixPrint, at: number) {
    const print = makerPublicPrint(trade, rules, tick);
    if (!print) { unsupportedPrints++; return; }
    const { lots, price, side } = print;
    const quote = quotes.get(side);
    if (!quote || trade.eventAt > at || at - trade.eventAt > 3_000) return;
    const limit = quote.order.limitPriceQuoteLotsPerSol;
    const through = side === 'buy' ? price < limit : price > limit;
    if (price !== limit && !through) return;
    if (trade.eventAt <= quote.acceptedAt) { ambiguousTiming++; return; }
    if (through) throughPrints++;
    else atPricePrints++;
    const before = quote.ahead;
    const state = journal.order(quote.order.clientOrderId);
    if (!state || state.status !== 'open') throw new Error('Resting paper quote has no open journal order.');
    const remaining = BigInt(state.acceptedBaseLots) - BigInt(state.filledBaseLots);
    const capacity = min(remaining, openCapacity(quote.order));
    const zeroAhead = min(capacity, lots);
    const { filled, ahead } = queueModel === 'trade-through' && !through ? { filled: 0n, ahead: before } :
      makerQueueFill(lots, before, capacity, through);
    quote.ahead = ahead;
    eligiblePrintLots += lots;
    noQueueLots += zeroAhead;
    modeledLots += filled;
    if (filled > 0n) {
      observe({ kind: 'paper-fill', at, clientOrderId: quote.order.clientOrderId, signature: trade.signature,
        filledBaseLots: String(filled) });
      modeledFills++;
      peakPosition = max(peakPosition, max(journal.position, -journal.position));
      if (filled === remaining) { quotes.delete(side); endOrder(at, quote.order, 'filled'); }
    }
    observed.push({ at, eventAt: trade.eventAt, signature: trade.signature, paperQuoteId: quote.id, side,
      observedPriceQuoteLotsPerSol: String(price), paperPriceQuoteLotsPerSol: String(limit), relation: through ? 'through' : 'at-price',
      publicBaseLots: String(lots), queueAheadBeforeBaseLots: String(before), zeroAheadCandidateBaseLots: String(zeroAhead),
      modeledFillBaseLots: String(filled), inventoryBaseLots: String(journal.position) });
  }

  function ingest(event: MakerEvent) {
    const { at } = event;
    if (ended || !Number.isSafeInteger(at) || at <= 0 || at < lastAt) throw new Error('Invalid event order in Phoenix maker shadow.');
    lastAt = at;
    const decision = frozenDecision?.(event, journal.position);
    if (decision?.withdraw && decision.withdraw !== 'replace') withdraw(at, decision.withdraw);
    if (gapsBeforeTimers && (event.kind === 'book-gap' || event.kind === 'fill-gap' || event.kind === 'end')) {
      if (event.kind === 'fill-gap') feedAt = undefined;
      if (event.kind === 'book-gap') latestBook = undefined;
      withdraw(at, event.kind === 'end' ? 'end-of-tape' : event.kind);
    }
    advance(at, event.kind === 'book' ? event.book.slot : undefined);
    if (event.kind === 'end') {
      withdraw(at, 'end-of-tape');
      ended = true;
    } else if (event.kind === 'book-gap' || event.kind === 'fill-gap') {
      if (event.kind === 'fill-gap') feedAt = undefined;
      else latestBook = undefined;
      withdraw(at, event.kind);
    } else if (event.kind === 'ready') feedAt = at;
    else if (event.kind === 'pulse' || event.kind === 'fills') {
      if (feedAt === undefined) return;
      feedAt = at;
      if (event.kind === 'fills') {
        const batch = new Set<string>();
        for (const trade of event.fills) {
          if (at >= quoteNotBefore) publicPrints++;
          if (seenTransactions.has(trade.signature)) { if (at >= quoteNotBefore) repeatedPrints++; continue; }
          batch.add(trade.signature);
          if (at >= quoteNotBefore && fresh(at)) measure(trade, at);
        }
        for (const signature of batch) seenTransactions.add(signature);
      }
    } else if (event.kind === 'book') {
      latestBook = event;
      if (!midpoint(event.book) || event.book.bids[0][0] >= event.book.asks[0][0]) {
        latestBook = undefined;
        withdraw(at, 'one-sided-or-locked-book');
      } else if (decision ? decision.intents.length > 0 : at >= quoteNotBefore && fresh(at) && !pending && at - lastDecisionAt >= policy.refreshMs && (!paperPilot || lastDecisionAt === -Infinity)) {
        const intents = decision?.intents ?? decideMakerOrders(strategy, journal, event.book, namespace, at);
        const orders: IdentifiedIntent[] = intents.map(intent => ({ side: intent.side, policy: 'post-only',
          limitPriceQuoteLotsPerSol: BigInt(intent.limitPriceQuoteLotsPerSol), baseLots: BigInt(intent.requestedBaseLots),
          clientOrderId: intent.clientOrderId, ...(paperPilot && { lastValidSlot: event.book.slot + policy.orderLifetimeSlots }) }));
        if (paperPilot && (orders.length !== 2 || orders.some(order =>
          order.baseLots * order.limitPriceQuoteLotsPerSol > usdToQuoteLots(policy.maxQuoteNotionalUsdc) * scale))) return;
        recordMakerIntents(journal, intents);
        lifecycle.push(...intents);
        lastDecisionAt = at;
        pending = { at: at + policy.orderLatencyMs, orders };
        decisions.push({ at, action: 'quote-intents', arrivalAt: pending.at, bookSlot: event.book.slot, positionBaseLots: String(journal.position),
          orders: orders.map(summarizeOrder) });
      }
    }
  }

  return { ingest, orderState: journal.snapshot, lifecycleSince: (offset: number) => lifecycle.slice(offset), finish() {
    if (!ended) throw new Error('The shadow input has no end marker.');
    return { decisions, observed, lifecycle, stats: { quoteActivations: quoteId, publicPrints, repeatedPrints, unsupportedPrints,
      atPricePrints, throughPrints, ambiguousTiming, modeledFills, eligiblePrintBaseLots: String(eligiblePrintLots),
      zeroAheadCandidateBaseLots: String(noQueueLots), modeledFillBaseLots: String(modeledLots),
      queueModelDifferenceBaseLots: String(noQueueLots - modeledLots), endingInventoryBaseLots: String(journal.position),
      maxAbsoluteInventoryBaseLots: String(peakPosition), baseLotsPerSol: String(scale) } };
  } };
}
