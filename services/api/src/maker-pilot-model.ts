import { baseUnitsToBaseLotsWithMarketParams, usdToQuoteLots } from '@ellipsis-labs/rise';
import type { ReplayMarketRules } from '@market-reps/arena-contract';
import type { BookSnapshot } from '@market-reps/execution/phoenix/tape';
import type { PhoenixLiveFillFrame } from '@market-reps/execution/phoenix/tape';
import type { PilotIntent } from './phoenix-pilot-venue.ts';
import { makerPublicPrint, makerQueueFill, makerPolicy } from '@market-reps/execution/phoenix';

export function comparePilotFill(intent: PilotIntent, rules: ReplayMarketRules, entry: { book: BookSnapshot; receivedAt: number },
  frames: PhoenixLiveFillFrame[], openAt: number, closeAt: number, actualLots: string) {
  const from = Math.floor(openAt / 1000) * 1000;
  const until = Math.floor(closeAt / 1000) * 1000 + 1_000;
  const capacity = BigInt(intent.requestedBaseLots);
  const limit = BigInt(intent.limitPriceQuoteLotsPerSol);
  const tick = BigInt(rules.tickSize) * 10n ** BigInt(rules.baseLotsDecimals);
  const levels = intent.side === 'buy' ? entry.book.bids : entry.book.asks;
  const displayed = levels.find(([price]) => usdToQuoteLots(price) === limit);
  const initialAhead = displayed ? baseUnitsToBaseLotsWithMarketParams(displayed[1], rules) : 0n;
  let heartbeat: number | undefined;
  let coverage = false;
  let initialized = false;
  let best = { ahead: initialAhead, filled: 0n };
  let worst = { ahead: initialAhead, filled: 0n };
  const transactions = new Set<string>();
  let boundaryPrints = 0;

  for (const frame of frames) {
    if (frame.kind === 'gap') {
      if (frame.receivedAt <= until && frame.receivedAt >= from) coverage = false;
      heartbeat = undefined;
      continue;
    }
    if (frame.kind === 'ready' || frame.kind === 'pulse' || frame.kind === 'fills') {
      if (frame.receivedAt <= from) heartbeat = frame.receivedAt;
      else if (frame.receivedAt <= until + makerPolicy.feedMaxIdleMs) {
        if (!initialized) {
          coverage = heartbeat !== undefined && from - heartbeat <= makerPolicy.feedMaxIdleMs;
          initialized = true;
        }
        if (heartbeat === undefined || (heartbeat < until && frame.receivedAt - heartbeat > makerPolicy.feedMaxIdleMs)) coverage = false;
        heartbeat = frame.receivedAt;
      }
    }
    if (frame.kind !== 'fills' || frame.receivedAt > until + 3_000) continue;
    const seen = new Set<string>();
    for (const trade of frame.fills) {
      if (trade.eventAt < from || trade.eventAt >= until || trade.eventAt > frame.receivedAt || frame.receivedAt - trade.eventAt > 3_000 ||
          transactions.has(trade.signature)) continue;
      seen.add(trade.signature);
      const print = makerPublicPrint(trade, rules, tick);
      if (!print || print.side !== intent.side) continue;
      const through = print.side === 'buy' ? print.price < limit : print.price > limit;
      if (print.price !== limit && !through) continue;
      const add = (prior: typeof best) => {
        const { filled, ahead } = makerQueueFill(print.lots, prior.ahead, capacity - prior.filled, through);
        return { filled: prior.filled + filled, ahead };
      };
      best = add(best);
      if (trade.eventAt >= from + 1_000 && trade.eventAt < until - 1_000) worst = add(worst);
      else boundaryPrints++;
    }
    for (const signature of seen) transactions.add(signature);
  }

  const covered = coverage && heartbeat !== undefined && heartbeat >= until;
  const freshEntry = entry.receivedAt <= openAt + 999 && openAt - entry.receivedAt <= makerPolicy.bookMaxAgeMs;
  const actual = BigInt(actualLots);
  const comparable = covered && freshEntry;
  return { clientOrderId: intent.clientOrderId, method: 'displayed-queue-at-submit', actualFilledBaseLots: actualLots,
    displayedAheadBaseLots: String(initialAhead), entryBookFreshAtAck: freshEntry, publicTapeCovered: covered, boundaryPrints,
    modeledFillLowerBaseLots: comparable ? String(worst.filled) : null,
    modeledFillUpperBaseLots: comparable ? String(best.filled) : null,
    actualMinusModelLowerBaseLots: comparable ? String(actual - best.filled) : null,
    actualMinusModelUpperBaseLots: comparable ? String(actual - worst.filled) : null };
}
