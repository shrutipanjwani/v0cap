import { baseUnitsToBaseLotsWithMarketParams, usdToQuoteLots } from '@ellipsis-labs/rise';
import type { PhoenixMarketUnits } from '@market-reps/execution/phoenix';
import { readBookTape, type TapeEvent } from '@market-reps/execution/phoenix/tape';
import type { PhoenixLiveFillFrame } from '@market-reps/execution/phoenix/tape';
import type { PilotIntent } from './phoenix-pilot-venue.ts';
import { makerPublicPrint, makerQueueFill, makerPolicy } from '@market-reps/execution/phoenix';

export type QuoteWindow = { openAt: number; closeAt: number; ackReceivedAt: number | null; ackSlot?: number;
  actualLots: string | null; firstVenueFillAt: number | null; blind?: boolean };

export async function readCalibrationBooks(path: string) {
  const events: TapeEvent[] = [];
  for await (const event of readBookTape(path)) if (event.kind !== 'header') events.push(event);
  return events;
}

type QueueModel = 'displayed-queue-at-ack-v2' | 'displayed-queue-with-uncross-v1' | 'zero-queue-with-uncross-v1';

export function pilotEntryBook(books: TapeEvent[], ackReceivedAt: number | null, ackSlot?: number) {
  let entry: Extract<TapeEvent, { kind: 'book' }> | undefined;
  for (const event of books) {
    if (ackReceivedAt === null || event.receivedAt > ackReceivedAt) break;
    if (event.kind === 'gap' || event.kind === 'end') entry = undefined;
    else if (ackSlot === undefined || event.slot < ackSlot) entry = event;
  }
  const bookAgeMs = entry && ackReceivedAt !== null ? ackReceivedAt - (entry.transport === 'http' ? entry.requestedAt : entry.receivedAt) : null;
  return { entry, bookAgeMs };
}

export function comparePilotFill(intent: PilotIntent, rules: PhoenixMarketUnits, books: TapeEvent[], frames: PhoenixLiveFillFrame[],
  { openAt, closeAt, ackReceivedAt, ackSlot, actualLots, firstVenueFillAt, blind }: QuoteWindow, method: QueueModel = 'displayed-queue-at-ack-v2') {
  const from = Math.floor(openAt / 1000) * 1000;
  const until = Math.floor(closeAt / 1000) * 1000 + 1_000;
  const coverageStart = blind || actualLots !== null ? from : openAt;
  const coverageEnd = blind ? until + 3_000 : actualLots === null ? closeAt : until;
  const capacity = BigInt(intent.requestedBaseLots);
  const limit = BigInt(intent.limitPriceQuoteLotsPerSol);
  const tick = BigInt(rules.tickSize) * 10n ** BigInt(rules.baseLotsDecimals);
  const { entry, bookAgeMs } = pilotEntryBook(books, ackReceivedAt, ackSlot);
  const levels = entry ? (intent.side === 'buy' ? entry.bids : entry.asks) : [];
  const displayed = levels.find(([price]) => usdToQuoteLots(price) === limit);
  const initialAhead = displayed ? baseUnitsToBaseLotsWithMarketParams(displayed[1], rules) : 0n;
  let heartbeat: number | undefined;
  let coverage = false;
  let started = false;
  let continuous = false;
  let firstBest: number | null = null;
  let firstWorst: number | null = null;
  let latePrints = 0;
  const assumedAhead = method === 'zero-queue-with-uncross-v1' ? 0n : initialAhead;
  let best = { ahead: assumedAhead, filled: 0n };
  let worst = { ahead: assumedAhead, filled: 0n };
  let atOrThroughUncrossPrints = 0;
  const transactions = new Set<string>();
  let boundaryPrints = 0;

  for (const frame of frames) {
    if (!coverage) {
      if (!started && frame.receivedAt >= coverageStart) {
        started = true;
        continuous = heartbeat !== undefined && coverageStart - heartbeat <= makerPolicy.feedMaxIdleMs;
      }
      if (frame.kind === 'gap' || frame.kind === 'end' || frame.kind === 'ready') {
        if (started) continuous = false;
        heartbeat = frame.kind === 'ready' ? frame.receivedAt : undefined;
      } else if (heartbeat !== undefined) {
        if (started && frame.receivedAt - heartbeat > makerPolicy.feedMaxIdleMs) continuous = false;
        heartbeat = frame.receivedAt;
        coverage = continuous && heartbeat >= coverageEnd;
      }
    }
    if (frame.kind !== 'fills' || frame.receivedAt < coverageStart) continue;
    const seen = new Set<string>();
    for (const trade of frame.fills) {
      if (trade.eventAt < from || trade.eventAt >= until || transactions.has(trade.signature)) continue;
      if (trade.eventAt > frame.receivedAt || frame.receivedAt - trade.eventAt > 3_000) { latePrints++; continue; }
      seen.add(trade.signature);
      const print = makerPublicPrint(trade, rules, tick, method !== 'displayed-queue-at-ack-v2');
      if (!print || print.side !== intent.side) continue;
      const through = print.side === 'buy' ? print.price < limit : print.price > limit;
      if (print.price !== limit && !through) continue;
      if (trade.instruction === 'UncrossCrank') atOrThroughUncrossPrints++;
      const add = (prior: typeof best) => {
        const { filled, ahead } = makerQueueFill(print.lots, prior.ahead, capacity - prior.filled, through);
        return { filled: prior.filled + filled, ahead };
      };
      best = add(best);
      if (best.filled > 0n && firstBest === null) firstBest = trade.eventAt;
      if (trade.eventAt >= from + 1_000 && trade.eventAt < until - 1_000) worst = add(worst);
      else boundaryPrints++;
      if (worst.filled > 0n && firstWorst === null) firstWorst = trade.eventAt;
    }
    for (const signature of seen) transactions.add(signature);
  }

  const freshEntry = bookAgeMs !== null && bookAgeMs <= makerPolicy.bookMaxAgeMs;
  const lastLevel = levels.at(-1);
  const depthKnown = lastLevel && (intent.side === 'buy' ? limit >= usdToQuoteLots(lastLevel[0]) : limit <= usdToQuoteLots(lastLevel[0]));
  const gaps = [];
  if (ackReceivedAt === null) gaps.push('missing-ack-receipt');
  if (!freshEntry) gaps.push('missing-or-stale-book');
  if (!depthKnown) gaps.push('quote-outside-recorded-depth');
  if (!coverage) gaps.push('fill-stream-coverage');
  if ((frames.at(-1)?.receivedAt ?? 0) < until + 3_000) gaps.push('incomplete-print-delivery-window');
  if (latePrints) gaps.push('print-time-out-of-bounds');
  const comparable = gaps.length === 0;
  const firstMs = (at: number | null) => at === null ? null : Math.max(0, at - from);
  return { clientOrderId: intent.clientOrderId, side: intent.side, method, actualFilledBaseLots: actualLots,
    atOrThroughUncrossPrints,
    bookSlot: entry?.slot ?? null, bookReceivedAt: entry?.receivedAt ?? null, bookAgeMs, gaps, eligible: comparable,
    displayedAheadBaseLots: depthKnown ? String(initialAhead) : null, entryBookFreshAtAck: freshEntry, publicTapeCovered: coverage, boundaryPrints, latePrints,
    timeResolutionMs: 1_000, actualFirstFillMs: firstMs(firstVenueFillAt),
    optimisticFirstFillMs: comparable ? firstMs(firstBest) : null, conservativeFirstFillMs: comparable ? firstMs(firstWorst) : null,
    modeledFillLowerBaseLots: comparable ? String(worst.filled) : null,
    modeledFillUpperBaseLots: comparable ? String(best.filled) : null,
    actualMinusModelLowerBaseLots: comparable && actualLots !== null ? String(BigInt(actualLots) - best.filled) : null,
    actualMinusModelUpperBaseLots: comparable && actualLots !== null ? String(BigInt(actualLots) - worst.filled) : null };
}

export function comparePilotQueues(intent: PilotIntent, rules: PhoenixMarketUnits, books: TapeEvent[], frames: PhoenixLiveFillFrame[], window: QuoteWindow) {
  const baseline = comparePilotFill(intent, rules, books, frames, window);
  const alternatives = (['displayed-queue-with-uncross-v1', 'zero-queue-with-uncross-v1'] as const).map(method => {
    const model = comparePilotFill(intent, rules, books, frames, window, method);
    return { method, atOrThroughUncrossPrints: model.atOrThroughUncrossPrints,
      modeledFillLowerBaseLots: model.modeledFillLowerBaseLots, modeledFillUpperBaseLots: model.modeledFillUpperBaseLots,
      optimisticFirstFillMs: model.optimisticFirstFillMs, conservativeFirstFillMs: model.conservativeFirstFillMs };
  });
  return { ...baseline, alternatives };
}
