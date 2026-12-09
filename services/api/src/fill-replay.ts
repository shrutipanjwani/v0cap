import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { BPS_DENOMINATOR, QUOTE_LOTS_PER_USD, baseUnitsToBaseLotsWithMarketParams, feeRateToMicro, usdToQuoteLots } from '@ellipsis-labs/rise';
import type { BookLevel, ExecutionReplayReport, MissingReplayBook, ReplayMarketRules, ReplayPolicy, ReplaySetup } from '@market-reps/arena-contract';
import { readBookTape } from './book-tape.ts';
import type { BookSnapshot, TapeEvent } from './book-tape.ts';

export const defaultReplaySetup = {
  side: 'buy', notionalUsd: 200_000, capBps: 3, slices: 6, intervalMs: 8_000, latencyMs: 250, maxBookAgeMs: 1_000,
} satisfies ReplaySetup;
export const maxReplayNotionalUsd = Number.MAX_SAFE_INTEGER / Number(QUOTE_LOTS_PER_USD);

export async function readRecordedReplayRules(): Promise<ReplayMarketRules> {
  return JSON.parse(await readFile(new URL('../order-review-market.json', import.meta.url), 'utf8'));
}

type BookEvent = Extract<TapeEvent, { kind: 'book' }>;
type Coverage = { book: BookEvent } | { missing: MissingReplayBook };
type Attempt = {
  arrivalMs: number;
  requested: bigint;
  filled: bigint;
  turnover: bigint;
  fee: bigint;
  status: ReplayPolicy['orders'][number]['status'];
  book?: BookEvent;
};
type Policy = {
  name: 'immediate' | 'sliced';
  orders: { arrivalMs: number; requested: bigint }[];
  attempts: Attempt[];
  available: Map<bigint, bigint>;
};

const quoteUsd = (atoms: bigint) => Number(atoms) / Number(QUOTE_LOTS_PER_USD);
const roundUp = (numerator: bigint, denominator: bigint) => (numerator + denominator - 1n) / denominator;

function midpoint(book: BookSnapshot) {
  if (book.bids.length && book.asks.length) return (usdToQuoteLots(book.bids[0][0]) + usdToQuoteLots(book.asks[0][0])) / 2n;
}

function visibleDepth(levels: BookLevel[], cap: bigint, tick: bigint, side: ReplaySetup['side'], rules: ReplayMarketRules) {
  const depth = new Map<bigint, bigint>();
  for (const [price, amount] of levels) {
    const quote = usdToQuoteLots(price);
    if (side === 'buy' ? quote > cap : quote < cap) break;
    if (quote % tick !== 0n) throw new Error('A replay price does not align with the saved Phoenix tick size.');
    depth.set(quote, baseUnitsToBaseLotsWithMarketParams(amount, rules));
  }
  return depth;
}

function replayAttempt(policy: Policy, order: Policy['orders'][number], coverage: Coverage, scale: bigint, feeRate: bigint): Attempt {
  if ('missing' in coverage) return { ...order, status: coverage.missing, filled: 0n, turnover: 0n, fee: 0n };

  let remaining = order.requested;
  let turnover = 0n;
  for (const [price, available] of policy.available) {
    if (remaining === 0n) break;
    const used = remaining < available ? remaining : available;
    policy.available.set(price, available - used);
    remaining -= used;
    turnover += used * price / scale;
  }
  const status = remaining === 0n ? 'filled' : remaining === order.requested ? 'no-depth' : 'partial';
  return { ...order, filled: order.requested - remaining, turnover, fee: roundUp(turnover * feeRate, QUOTE_LOTS_PER_USD), status, book: coverage.book };
}

export async function replayFills(path: string, setup: ReplaySetup, rules: ReplayMarketRules): Promise<ExecutionReplayReport> {
  const { side, notionalUsd, capBps, slices, intervalMs, latencyMs, maxBookAgeMs } = setup;
  if (!Number.isFinite(notionalUsd) || notionalUsd <= 0 || notionalUsd > maxReplayNotionalUsd) {
    throw new RangeError('Enter a positive order size within the simulator’s quote precision.');
  }
  if ((side !== 'buy' && side !== 'sell') ||
      !Number.isSafeInteger(capBps) || capBps < 0 || capBps > 100 || !Number.isSafeInteger(slices) || slices < 2 || slices > 100 ||
      !Number.isSafeInteger(intervalMs) || intervalMs < 1 || intervalMs > 900_000 ||
      !Number.isSafeInteger(latencyMs) || latencyMs < 0 || latencyMs > 60_000 ||
      !Number.isSafeInteger(maxBookAgeMs) || maxBookAgeMs < 1 || maxBookAgeMs > 60_000) {
    throw new Error('Invalid replay parameters. Run replay:fills with --help for the supported ranges.');
  }
  if (!Number.isSafeInteger(rules.capturedAt) || rules.capturedAt <= 0 || !rules.source ||
      !Number.isSafeInteger(rules.tickSize) || rules.tickSize <= 0 || !Number.isSafeInteger(rules.baseLotsDecimals) ||
      rules.baseLotsDecimals < 0 || rules.baseLotsDecimals > 6 || !Number.isFinite(rules.takerFee) || rules.takerFee < 0 || rules.takerFee >= 1) {
    throw new Error('Saved Phoenix rules have unsupported precision or fees.');
  }

  const scale = 10n ** BigInt(rules.baseLotsDecimals);
  const tick = BigInt(rules.tickSize) * scale;
  const feeRate = BigInt(feeRateToMicro(rules.takerFee));
  const direction = setup.side === 'buy' ? 1n : -1n;
  const baseUnits = (lots: bigint) => Number(lots) / Number(scale);
  const evidence = createHash('sha256');
  const policies: Policy[] = [];
  let decision: { book: BookEvent; mid: bigint; cap: bigint; target: bigint; horizonMs: number } | undefined;
  let lastBook: BookEvent | undefined;
  let gapOpen = false;
  let published = new Map<bigint, bigint>();
  let horizonMid: bigint | undefined;
  let horizonMissing: MissingReplayBook | 'one-sided-book' = 'outside-tape';
  let horizonEvaluated = false;
  let tapeStartedAt = 0;
  let tapeEndedMs = 0;
  let effectiveMaxBookAgeMs = maxBookAgeMs;

  function coverageAt(arrival: number, nextIsGap: boolean): Coverage {
    if (!lastBook || gapOpen || (nextIsGap && arrival > lastBook.offsetMs)) return { missing: 'book-gap' };
    if (arrival - lastBook.offsetMs > effectiveMaxBookAgeMs) return { missing: 'stale-book' };
    return { book: lastBook };
  }

  function evaluateThrough(offset: number, inclusive: boolean, nextIsGap: boolean) {
    const isDue = (arrival: number) => inclusive ? arrival <= offset : arrival < offset;
    for (const policy of policies) {
      for (const order of policy.orders.slice(policy.attempts.length)) {
        if (!isDue(order.arrivalMs)) break;
        policy.attempts.push(replayAttempt(policy, order, coverageAt(order.arrivalMs, nextIsGap), scale, feeRate));
      }
    }
    if (decision && !horizonEvaluated && isDue(decision.horizonMs)) {
      const coverage = coverageAt(decision.horizonMs, nextIsGap);
      if ('missing' in coverage) horizonMissing = coverage.missing;
      else {
        horizonMid = midpoint(coverage.book);
        horizonMissing = 'one-sided-book';
      }
      horizonEvaluated = true;
    }
  }

  for await (const record of readBookTape(path)) {
    evidence.update(JSON.stringify(record) + '\n');
    if (record.kind === 'header') {
      if (record.symbol !== rules.symbol || rules.capturedAt > record.startedAt) {
        throw new Error('Saved market rules must match the tape market and predate capture.');
      }
      tapeStartedAt = record.startedAt;
      effectiveMaxBookAgeMs = Math.min(maxBookAgeMs, record.bookTimeoutMs);
      continue;
    }

    evaluateThrough(record.offsetMs, record.kind === 'end', record.kind === 'gap');
    if (record.kind === 'end') {
      tapeEndedMs = record.offsetMs;
      continue;
    }
    if (record.kind === 'gap') {
      gapOpen = true;
      continue;
    }

    const mid = midpoint(record);
    if (!decision && mid !== undefined) {
      const target = usdToQuoteLots(setup.notionalUsd) * scale / mid;
      const sliceCount = BigInt(setup.slices);
      if (target < sliceCount) throw new RangeError('This order size cannot cover one Phoenix lot per slice.');
      const limit = mid * (BPS_DENOMINATOR + direction * BigInt(setup.capBps));
      const tickDenominator = tick * BPS_DENOMINATOR;
      const capTicks = setup.side === 'buy' ? limit / tickDenominator : roundUp(limit, tickDenominator);
      const firstArrivalMs = record.offsetMs + setup.latencyMs;
      decision = { book: record, mid, cap: capTicks * tick, target, horizonMs: firstArrivalMs + (setup.slices - 1) * setup.intervalMs };
      policies.push(
        { name: 'immediate', orders: [{ arrivalMs: firstArrivalMs, requested: target }], attempts: [], available: new Map() },
        { name: 'sliced', orders: Array.from({ length: setup.slices }, (_, index) => ({
          arrivalMs: firstArrivalMs + index * setup.intervalMs,
          requested: target / sliceCount + (BigInt(index) < target % sliceCount ? 1n : 0n),
        })), attempts: [], available: new Map() },
      );
    }

    if (decision) {
      const nextDepth = visibleDepth(setup.side === 'buy' ? record.asks : record.bids, decision.cap, tick, setup.side, rules);
      for (const policy of policies) {
        const available = new Map<bigint, bigint>();
        for (const [price, size] of nextDepth) {
          const displayedChange = size - (published.get(price) ?? 0n);
          const updated = (policy.available.get(price) ?? 0n) + displayedChange;
          available.set(price, updated > 0n ? updated : 0n);
        }
        policy.available = available;
      }
      published = nextDepth;
    }
    lastBook = record;
    gapOpen = false;
  }

  if (!decision) throw new Error('The tape has no two-sided Phoenix book to use as a decision benchmark.');
  const { mid, target, cap, book: decisionBook, horizonMs } = decision;

  const results = policies.map((policy): ReplayPolicy => {
    for (const order of policy.orders.slice(policy.attempts.length)) {
      policy.attempts.push(replayAttempt(policy, order, { missing: 'outside-tape' }, scale, feeRate));
    }
    let filled = 0n;
    let turnover = 0n;
    let fees = 0n;
    let blockedOrders = 0;
    for (const attempt of policy.attempts) {
      filled += attempt.filled;
      turnover += attempt.turnover;
      fees += attempt.fee;
      if (!attempt.book) blockedOrders++;
    }
    const remaining = target - filled;
    const fillShortfall = (turnover - filled * mid / scale) * direction + fees;
    const opportunity = remaining === 0n ? 0n : horizonMid === undefined ? null : (horizonMid - mid) * remaining * direction / scale;
    return {
      policy: policy.name,
      filledBase: baseUnits(filled),
      unfilledBase: baseUnits(remaining),
      fillPct: 100 * Number(filled) / Number(target),
      filledNotionalUsd: quoteUsd(turnover),
      averagePriceUsd: filled > 0n ? quoteUsd((turnover * scale + filled / 2n) / filled) : null,
      feeUsd: quoteUsd(fees),
      executedShortfallUsd: quoteUsd(fillShortfall),
      unfilledOpportunityCostUsd: opportunity === null ? null : quoteUsd(opportunity),
      implementationShortfallUsd: opportunity === null || blockedOrders > 0 ? null : quoteUsd(fillShortfall + opportunity),
      blockedOrders,
      status: blockedOrders > 0 ? 'incomplete-evidence' : remaining === 0n ? 'filled' : filled === 0n ? 'unfilled' : 'partial',
      orders: policy.attempts.map(attempt => ({
        arrivalMs: attempt.arrivalMs, requestedBase: baseUnits(attempt.requested), filledBase: baseUnits(attempt.filled),
        status: attempt.status, notionalUsd: quoteUsd(attempt.turnover), feeUsd: quoteUsd(attempt.fee),
        observedBook: attempt.book ? {
          sequence: attempt.book.sequence, slot: attempt.book.slot, slotIndex: attempt.book.slotIndex,
          offsetMs: attempt.book.offsetMs, ageMs: attempt.arrivalMs - attempt.book.offsetMs,
        } : null,
      })),
    };
  });

  return {
    model: 'capped-displayed-depth-v1', evidenceSha256: evidence.digest('hex'), tapeStartedAt, tapeEndedMs, setup, effectiveMaxBookAgeMs, rules,
    decision: { offsetMs: decisionBook.offsetMs, sequence: decisionBook.sequence, slot: decisionBook.slot, referencePriceUsd: quoteUsd(mid), limitPriceUsd: quoteUsd(cap), targetBase: baseUnits(target) },
    horizon: { offsetMs: horizonMs, referencePriceUsd: horizonMid !== undefined ? quoteUsd(horizonMid) : null, unavailableReason: horizonMid === undefined ? horizonMissing : null },
    results,
  };
}
