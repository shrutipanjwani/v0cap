import { baseUnitsToBaseLotsWithMarketParams, usdToQuoteLots } from '@ellipsis-labs/rise';
import type { ReplayMarketRules } from '@market-reps/arena-contract';
import { parseBookSnapshot } from './book-tape.ts';
import type { BookSnapshot } from './book-tape.ts';
import { midpoint } from './displayed-fill.ts';
import { clientOrderId } from './maker-order-evidence.ts';
import type { QuoteLifecycleEvent } from './maker-order-evidence.ts';
import type { PhoenixPrint } from './phoenix-flow.ts';
import type { MarketStrategy, OrderIntent, OrderSide } from './strategy-runtime.ts';

export const makerPolicy = {
  version: 'phoenix-sol-maker-shadow-v1', bookMaxAgeMs: 1_000, feedMaxIdleMs: 5_000,
  orderLatencyMs: 250, refreshMs: 2_500, expireMs: 12_000,
  quoteBaseLots: '100', maxInventoryBaseLots: '300', halfSpreadTicks: '1', maxInventorySkewTicks: '2',
} as const;

export const pilotLimits = { quoteBaseLots: '5', maxInventoryBaseLots: '5', maxQuoteNotionalUsdc: '10',
  maxNetworkFeeLamports: '10000', orderLifetimeSlots: 90, maxApprovalMs: 28_000, observationMs: 150_000 } as const;

export const paperPilotPolicy = { ...makerPolicy, version: 'phoenix-sol-maker-paper-pilot-v1',
  quoteBaseLots: pilotLimits.quoteBaseLots, maxInventoryBaseLots: pilotLimits.maxInventoryBaseLots,
  maxQuoteNotionalUsdc: pilotLimits.maxQuoteNotionalUsdc, orderLifetimeSlots: pilotLimits.orderLifetimeSlots } as const;

export type MakerEvent =
  | { kind: 'book'; at: number; book: BookSnapshot }
  | { kind: 'fills'; at: number; fills: PhoenixPrint[] }
  | { kind: 'ready' | 'pulse' | 'fill-gap' | 'book-gap' | 'end'; at: number };

export type MakerQueueModel = 'displayed-depth' | 'zero-queue' | 'trade-through';

export function parseMakerEvent(line: string): MakerEvent {
  const row = JSON.parse(line) as MakerEvent;
  if (!row || !['book', 'fills', 'ready', 'pulse', 'fill-gap', 'book-gap', 'end'].includes(row.kind)) {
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
type Resting = { id: number; acceptedAt: number; order: IdentifiedIntent; ahead: bigint; remaining: bigint };
const sides = ['buy', 'sell'] as const;
const min = (a: bigint, b: bigint) => a < b ? a : b;
const max = (a: bigint, b: bigint) => a > b ? a : b;
const maximum = BigInt(makerPolicy.maxInventoryBaseLots);
const size = BigInt(makerPolicy.quoteBaseLots);
const summarizeOrder = ({ side, policy, baseLots, limitPriceQuoteLotsPerSol }: OrderIntent) =>
  ({ side, policy, baseLots: String(baseLots), limitPriceQuoteLotsPerSol: String(limitPriceQuoteLotsPerSol) });

export function makerQuoter(tick: bigint, quoteSize = size, maxPosition = maximum): MarketStrategy<BookSnapshot, bigint, OrderIntent[]> {
  return { decide(book, position) {
    const mid = midpoint(book);
    if (!mid || book.bids[0][0] >= book.asks[0][0]) return [];
    const center = (mid / tick - position * BigInt(makerPolicy.maxInventorySkewTicks) / maxPosition) * tick;
    const edge = BigInt(makerPolicy.halfSpreadTicks) * tick;
    const bid = min(center - edge, usdToQuoteLots(book.bids[0][0]));
    const ask = max(center + edge, usdToQuoteLots(book.asks[0][0]));
    return sides.flatMap(side => {
      const price = side === 'buy' ? bid : ask;
      const capacity = side === 'buy' ? maxPosition - position : maxPosition + position;
      const baseLots = min(quoteSize, capacity);
      return baseLots > 0n && price > 0n ? [{ side, policy: 'post-only', baseLots, limitPriceQuoteLotsPerSol: price }] : [];
    });
  } };
}

export function makerPublicPrint(trade: PhoenixPrint, rules: ReplayMarketRules, tick: bigint) {
  if (!['PlaceMarketOrder', 'PlaceLimitOrder'].includes(trade.instruction)) return;
  const lots = baseUnitsToBaseLotsWithMarketParams(Math.abs(trade.takerBase), rules);
  if (lots <= 0n) return;
  const priceNumerator = usdToQuoteLots(Math.abs(trade.takerQuote)) * 10n ** BigInt(rules.baseLotsDecimals);
  if (priceNumerator % (lots * tick) !== 0n) return;
  return { lots, price: priceNumerator / lots, side: trade.takerBase > 0 ? 'sell' as const : 'buy' as const };
}

export function makerQueueFill(lots: bigint, ahead: bigint, capacity: bigint, through: boolean) {
  const available = through ? lots : max(0n, lots - ahead);
  return { filled: min(capacity, available), ahead: through ? 0n : max(0n, ahead - lots) };
}

export function createMakerShadow(rules: ReplayMarketRules, namespace = 'SOL-PERP',
  policy: typeof makerPolicy | typeof paperPilotPolicy = makerPolicy,
  { queueModel = 'displayed-depth', quoteNotBefore = 0 }: { queueModel?: MakerQueueModel; quoteNotBefore?: number } = {}) {
  const scale = 10n ** BigInt(rules.baseLotsDecimals);
  const tick = BigInt(rules.tickSize) * scale;
  if (rules.symbol !== 'SOL' || tick <= 0n) throw new Error('The shadow quoter requires Phoenix SOL market rules.');
  const inventoryCap = BigInt(policy.maxInventoryBaseLots);
  const openCapacity = (side: OrderSide, position: bigint) => side === 'buy' ? inventoryCap - position : inventoryCap + position;
  const strategy = makerQuoter(tick, BigInt(policy.quoteBaseLots), inventoryCap);
  const paperPilot = policy.version === paperPilotPolicy.version;
  if (paperPilot && rules.baseLotsDecimals !== 2) throw new Error('The paper pilot needs one SOL base lot to equal 0.01 SOL.');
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
  let position = 0n;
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

  function endOrder(at: number, order: IdentifiedIntent, reason: string) {
    lifecycle.push({ kind: 'paper-ended', at, clientOrderId: order.clientOrderId, reason });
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
      const remaining = min(openCapacity(side, position), order.baseLots);
      if (remaining <= 0n) { endOrder(at, order, 'inventory-limit'); continue; }
      const quote = { id: ++quoteId, acceptedAt: at, order, ahead, remaining };
      quotes.set(side, quote);
      lifecycle.push({ kind: 'paper-accepted', at, clientOrderId: order.clientOrderId, paperQuoteId: quote.id, acceptedBaseLots: String(remaining) });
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
    const capacity = min(quote.remaining, openCapacity(side, position));
    const zeroAhead = min(capacity, lots);
    const { filled, ahead } = queueModel === 'trade-through' && !through ? { filled: 0n, ahead: before } :
      makerQueueFill(lots, before, capacity, through);
    quote.ahead = ahead;
    eligiblePrintLots += lots;
    noQueueLots += zeroAhead;
    modeledLots += filled;
    if (filled > 0n) {
      lifecycle.push({ kind: 'paper-fill', at, clientOrderId: quote.order.clientOrderId, signature: trade.signature,
        filledBaseLots: String(filled) });
      modeledFills++;
      quote.remaining -= filled;
      position += side === 'buy' ? filled : -filled;
      peakPosition = max(peakPosition, max(position, -position));
      if (quote.remaining === 0n) { quotes.delete(side); endOrder(at, quote.order, 'filled'); }
    }
    observed.push({ at, eventAt: trade.eventAt, signature: trade.signature, paperQuoteId: quote.id, side,
      observedPriceQuoteLotsPerSol: String(price), paperPriceQuoteLotsPerSol: String(limit), relation: through ? 'through' : 'at-price',
      publicBaseLots: String(lots), queueAheadBeforeBaseLots: String(before), zeroAheadCandidateBaseLots: String(zeroAhead),
      modeledFillBaseLots: String(filled), inventoryBaseLots: String(position) });
  }

  function ingest(event: MakerEvent) {
    const { at } = event;
    if (ended || !Number.isSafeInteger(at) || at <= 0 || at < lastAt) throw new Error('Invalid event order in Phoenix maker shadow.');
    lastAt = at;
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
      } else if (at >= quoteNotBefore && fresh(at) && !pending && at - lastDecisionAt >= policy.refreshMs && (!paperPilot || lastDecisionAt === -Infinity)) {
        const orders = strategy.decide(event.book, position).map(order => ({ ...order,
          clientOrderId: clientOrderId(namespace, at, event.book.slot, order.side),
          ...(paperPilot && { lastValidSlot: event.book.slot + policy.orderLifetimeSlots }) }));
        if (paperPilot && (orders.length !== 2 || orders.some(order =>
          order.baseLots * order.limitPriceQuoteLotsPerSol > usdToQuoteLots(policy.maxQuoteNotionalUsdc) * scale))) return;
        for (const order of orders) lifecycle.push({ kind: 'intent', at, clientOrderId: order.clientOrderId, side: order.side,
          limitPriceQuoteLotsPerSol: String(order.limitPriceQuoteLotsPerSol), requestedBaseLots: String(order.baseLots) });
        lastDecisionAt = at;
        pending = { at: at + policy.orderLatencyMs, orders };
        decisions.push({ at, action: 'quote-intents', arrivalAt: pending.at, bookSlot: event.book.slot, positionBaseLots: String(position),
          orders: orders.map(summarizeOrder) });
      }
    }
  }

  return { ingest, finish() {
    if (!ended) throw new Error('The shadow input has no end marker.');
    return { decisions, observed, lifecycle, stats: { quoteActivations: quoteId, publicPrints, repeatedPrints, unsupportedPrints,
      atPricePrints, throughPrints, ambiguousTiming, modeledFills, eligiblePrintBaseLots: String(eligiblePrintLots),
      zeroAheadCandidateBaseLots: String(noQueueLots), modeledFillBaseLots: String(modeledLots),
      queueModelDifferenceBaseLots: String(noQueueLots - modeledLots), endingInventoryBaseLots: String(position),
      maxAbsoluteInventoryBaseLots: String(peakPosition), baseLotsPerSol: String(scale) } };
  } };
}
