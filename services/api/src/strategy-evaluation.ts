import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { feeRateToMicro, usdToQuoteLots } from '@ellipsis-labs/rise';
import { crossVenueBasisMetric, labMetrics, labVariantRef } from '@market-reps/arena-contract';
import type { CrossVenuePerpContext, ForwardTrialReport, PerpForwardReport, PerpStrategySpec, SpotFlowEvidence, StrategyFill, StrategyReplayReport, StrategyRun, StrategySpec } from '@market-reps/arena-contract';
import type { DecisionTrace, LabDecision, LabDraft, LabMetricQuery, LabReport, ReplayMarketRules, SignalReading } from '@market-reps/arena-contract';
import { readBookTape } from './book-tape.ts';
import type { TapeEvent, TapeHeader } from './book-tape.ts';
import { cappedPrice, fillDisplayedDepth, midpoint, quoteUsd, visibleDepth } from './displayed-fill.ts';
import { maxReplayNotionalUsd, readRecordedReplayRules } from './fill-replay.ts';
import { createForwardLock, createPerpForwardLock } from './forward-protocol.ts';
import { loadForwardSpot } from './forward-spot-evidence.ts';
import { perpFlowGate } from './perp-cohort.ts';
import { loadPhoenixBasis, phoenixBasisFile } from './phoenix-basis.ts';
import { loadPhoenixFlow } from './phoenix-flow.ts';
import { loadPhoenixLiveFills } from './phoenix-live-fills.ts';
import { spotPools } from './spot-trades.ts';
import type { SpotPoll, SpotTapeEnd, SpotTapeHeader } from './spot-trades.ts';
import type { MarketStrategy, OrderIntent, OrderSide } from './strategy-runtime.ts';

type Book = Extract<TapeEvent, { kind: 'book' }>;
type TrialSpot = Extract<SpotPoll, { status: 'ok' }>;
type CommonSpec = Omit<StrategySpec, 'minPoolUsd'>;
export type SimulatedMatch = Pick<StrategyFill, 'decisionAt' | 'arrivalAt' | 'bookAgeMs' | 'slot'> & {
  bookSequence: number;
  requestedBaseLots: bigint;
  filledBaseLots: bigint;
  notionalQuoteLots: bigint;
  feeQuoteLots: bigint;
  limitPriceQuoteLotsPerSol: bigint;
};
type MatchObserver = (leg: 'entry' | 'exit', match: SimulatedMatch) => void;
type OrderEvidence = NonNullable<DecisionTrace['order']>;
type DecisionObserver = (windowAt: number, variant: number, traces: DecisionTrace[]) => void;
type Gate = { result: 'waiting' | 'filtered'; reason: string };
type Challenger<Opportunity> = {
  variant: Exclude<StrategyRun['variant'], 'momentum'>;
  protocol: string;
  assess: (at: number, momentumBps: number) => { opportunity: Opportunity; gate?: Gate };
};

const bounded = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

function decisionBook({ receivedAt, slot, sequence, bids, asks }: Book) {
  return { receivedAt, slot, sequence, bids, asks };
}

function thresholdCheck(name: string, unit: SignalReading['unit'], source: string, observed: number,
  operator: SignalReading['operator'], threshold: number): SignalReading {
  return { name, unit, source, observed, operator, threshold, passed: operator === 'gte' ? observed >= threshold : observed <= threshold };
}

function latestAt<T>(items: readonly T[], at: number, timestamp: (item: T) => number) {
  let start = 0;
  let end = items.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (timestamp(items[middle]) <= at) start = middle + 1;
    else end = middle;
  }
  return start > 0 ? items[start - 1] : undefined;
}

export function parseStrategySpec(input: StrategySpec): StrategySpec {
  if (!input || typeof input !== 'object') throw new Error('Invalid strategy rules.');
  const { version, momentumWindowMs, momentumBps, flowWindowMs, minPoolUsd, minBuyShare, holdMs, notionalUsd, capBps, latencyMs } = input;
  if (version !== 1 || !Number.isSafeInteger(momentumWindowMs) || !bounded(momentumWindowMs, 1_000, 300_000) || !bounded(momentumBps, 0.1, 100) ||
      !Number.isSafeInteger(flowWindowMs) || !bounded(flowWindowMs, 1_000, 300_000) || !bounded(minPoolUsd, 1, maxReplayNotionalUsd) ||
      !bounded(minBuyShare, 0.5, 1) || !Number.isSafeInteger(holdMs) || !bounded(holdMs, 1_000, 300_000) ||
      !bounded(notionalUsd, 0.01, maxReplayNotionalUsd) || !Number.isSafeInteger(capBps) || !bounded(capBps, 0, 100) ||
      !Number.isSafeInteger(latencyMs) || !bounded(latencyMs, 0, 60_000)) throw new Error('Invalid strategy rules.');
  return { version, momentumWindowMs, momentumBps, flowWindowMs, minPoolUsd, minBuyShare, holdMs, notionalUsd, capBps, latencyMs };
}

export function parsePerpStrategySpec(input: PerpStrategySpec): PerpStrategySpec {
  if (!input || typeof input !== 'object') throw new Error('Invalid perp strategy rules.');
  const { minPoolUsd: minPerpUsd, ...rules } = parseStrategySpec({ ...input, minPoolUsd: input.minPerpUsd });
  return { ...rules, minPerpUsd };
}

async function loadSpotTape(path: string) {
  const raw = await readFile(path, 'utf8');
  const [header, ...rows] = raw.trimEnd().split('\n').map(line => JSON.parse(line)) as [SpotTapeHeader, ...(SpotPoll | SpotTapeEnd)[]];
  const end = rows.pop();
  if (header?.kind !== 'header' || header.format !== 'coingecko-sol-flow-v1' || header.source !== 'CoinGecko' ||
      !Number.isSafeInteger(header.startedAt) || !bounded(header.intervalMs, 15_000, 60_000) || end?.kind !== 'end' ||
      !Number.isSafeInteger(end.endedAt) || end.endedAt < header.startedAt ||
      JSON.stringify(header.pools) !== JSON.stringify(spotPools)) throw new Error('The CoinGecko spot tape is incomplete or unsupported.');

  const polls = new Map<string, SpotPoll[]>(spotPools.map(pool => [pool.address, []]));
  let prior = header.startedAt;
  for (const row of rows) {
    if (row.kind !== 'spot-poll' || !polls.has(row.pool) || !Number.isSafeInteger(row.receivedAt) || row.receivedAt < prior || row.receivedAt > end.endedAt ||
        (row.status !== 'unavailable' && row.status !== 'ok')) throw new Error('Invalid CoinGecko poll record.');
    if (row.status === 'ok' && (!Array.isArray(row.trades) || row.trades.length > 300 || new Set(row.trades.map(trade => trade.id)).size !== row.trades.length ||
        row.trades.some(trade => !trade.id || !trade.tx || !Number.isSafeInteger(trade.eventAt) || !bounded(trade.eventAt, 1, row.receivedAt) ||
          (trade.side !== 'buy' && trade.side !== 'sell') || !bounded(trade.usd, Number.MIN_VALUE, maxReplayNotionalUsd)))) throw new Error('Invalid CoinGecko trade evidence.');
    polls.get(row.pool)?.push(row);
    prior = row.receivedAt;
  }
  return { header, raw, polls };
}

function flowAsOf(polls: Map<string, SpotPoll[]>, at: number, spec: StrategySpec, maxAge: number): SpotFlowEvidence[] {
  const windowStart = at - spec.flowWindowMs;
  const assessments = spotPools.map(({ address }): { evidence: SpotFlowEvidence; fresh?: TrialSpot } => {
    const current = latestAt(polls.get(address) ?? [], at, poll => poll.receivedAt);
    const lastTradeAt = current?.status === 'ok' && current.trades.length ? Math.max(...current.trades.map(trade => trade.eventAt)) : null;
    const evidence: SpotFlowEvidence = {
      pool: address, receivedAt: current?.receivedAt ?? null, lastTradeAt, status: 'unavailable', tradeCount: null, buyShare: null, volumeUsd: null,
    };
    if (current?.status !== 'ok' || at - current.receivedAt > maxAge) return { evidence };
    if (lastTradeAt === null || lastTradeAt <= windowStart) return { evidence: { ...evidence, status: 'stale-trades' } };
    if (!current.trades.some(trade => trade.eventAt <= windowStart)) return { evidence: { ...evidence, status: 'window-uncovered' } };
    return { evidence: { ...evidence, status: 'usable' }, fresh: current };
  });
  if (assessments.some(item => !item.fresh)) return assessments.map(({ evidence }) => evidence);

  const venuesByTx = new Map<string, Set<string>>();
  const window = assessments.map(({ evidence, fresh }) => ({ evidence, trades: fresh?.trades.filter(trade => trade.eventAt > windowStart && trade.eventAt <= at) ?? [] }));
  for (const { evidence, trades } of window) {
    for (const trade of trades) {
      const venues = venuesByTx.get(trade.tx) ?? new Set<string>();
      venues.add(evidence.pool);
      venuesByTx.set(trade.tx, venues);
    }
  }
  return window.map(({ evidence, trades }) => {
    const clean = trades.filter(trade => venuesByTx.get(trade.tx)?.size === 1);
    const volumeUsd = clean.reduce((sum, trade) => sum + trade.usd, 0);
    const buyUsd = clean.reduce((sum, trade) => sum + (trade.side === 'buy' ? trade.usd : 0), 0);
    return { ...evidence, status: 'usable', tradeCount: clean.length, buyShare: volumeUsd > 0 ? buyUsd / volumeUsd : 0, volumeUsd };
  });
}

function spotChallenger(spec: StrategySpec, getSpot: (at: number) => SpotFlowEvidence[]): Challenger<NonNullable<StrategyReplayReport['opportunity']>> {
  return { variant: 'momentum-spot-flow', protocol: 'paired-sol-trial-v1', assess(at, momentumBps) {
    const spot = getSpot(at);
    const opportunity = { at, momentumBps, spot };
    if (spot.some(pool => pool.status !== 'usable')) {
      return { opportunity, gate: { result: 'waiting', reason: 'Momentum triggered. The recorded spot feeds could not verify buy flow at that time.' } };
    }
    if (spot.some(pool => (pool.volumeUsd ?? 0) < spec.minPoolUsd || (pool.buyShare ?? 0) < spec.minBuyShare)) {
      return { opportunity, gate: { result: 'filtered', reason: 'Momentum triggered. Spot buying fell below the strategy rule across the selected pools.' } };
    }
    return { opportunity };
  } };
}

async function createTrialEvaluator(folder: string, externalRaw: string, pinnedRules?: ReplayMarketRules) {
  const hash = createHash('sha256').update(externalRaw);
  const books: Book[] = [];
  const gaps: { after: number; until?: number }[] = [];
  let header: TapeHeader | undefined;
  let endOffset = 0;
  let gap: (typeof gaps)[number] | undefined;
  for await (const record of readBookTape(join(folder, 'phoenix.ndjson'))) {
    hash.update(JSON.stringify(record) + '\n');
    if (record.kind === 'header') header = record;
    if (record.kind === 'end') endOffset = record.offsetMs;
    if (record.kind === 'gap') {
      gap = { after: record.lastBookOffsetMs ?? -1 };
      gaps.push(gap);
    }
    if (record.kind === 'book') {
      if (gap) gap.until = record.offsetMs;
      gap = undefined;
      books.push(record);
    }
  }
  if (!header || !books.length || !endOffset) throw new Error('No complete Phoenix book recording is available.');
  const startedAt = header.startedAt;
  const rules = pinnedRules ?? await readRecordedReplayRules();
  if (rules.symbol !== header.symbol || rules.capturedAt > startedAt) throw new Error('Market rules do not predate the Phoenix tape.');
  hash.update(JSON.stringify(rules));

  const scale = 10n ** BigInt(rules.baseLotsDecimals);
  const tick = BigInt(rules.tickSize) * scale;
  const feeRate = BigInt(feeRateToMicro(rules.takerFee));
  const freshBookMs = Math.min(header.bookTimeoutMs, 1_000);
  const bookAt = (offset: number) => {
    if (offset < 0 || offset > endOffset || gaps.some(item => offset > item.after && (item.until === undefined || offset < item.until))) return;
    const book = latestAt(books, offset, item => item.offsetMs);
    if (book && offset - book.offsetMs <= freshBookMs) return book;
  };

  function takerOrder(spec: CommonSpec, side: OrderSide, decision: Book, baseLots: bigint): OrderIntent | undefined {
    const mid = midpoint(decision);
    if (mid === undefined) return;
    return { policy: 'ioc', side, baseLots, limitPriceQuoteLotsPerSol: cappedPrice(mid, spec.capBps, tick, side) };
  }

  function match(spec: CommonSpec, side: OrderSide, decision: Book, decisionOffset: number, quantity: bigint, onMatch?: MatchObserver,
    onOrder?: (order: OrderEvidence) => void) {
    const intent = takerOrder(spec, side, decision, quantity);
    const arrivalOffset = decisionOffset + spec.latencyMs;
    const book = spec.latencyMs === 0 ? decision : bookAt(arrivalOffset);
    if (!book || !intent) return;
    const { limitPriceQuoteLotsPerSol: cap, baseLots } = intent;
    const depth = visibleDepth(intent.side === 'buy' ? book.asks : book.bids, cap, tick, intent.side, rules);
    const initialDepth = onOrder && new Map(depth);
    const fill = fillDisplayedDepth(depth, baseLots, scale, feeRate);
    const summary: StrategyFill = {
      decisionAt: startedAt + decisionOffset, arrivalAt: startedAt + arrivalOffset, slot: book.slot, bookAgeMs: arrivalOffset - book.offsetMs,
      requestedSol: Number(quantity) / Number(scale), filledSol: Number(fill.filled) / Number(scale),
      notionalUsd: quoteUsd(fill.turnover), feeUsd: quoteUsd(fill.fee), limitUsd: quoteUsd(cap),
    };
    onMatch?.(side === 'buy' ? 'entry' : 'exit', {
      decisionAt: summary.decisionAt, arrivalAt: summary.arrivalAt, slot: book.slot, bookAgeMs: summary.bookAgeMs, bookSequence: book.sequence,
      requestedBaseLots: quantity, filledBaseLots: fill.filled, notionalQuoteLots: fill.turnover, feeQuoteLots: fill.fee,
      limitPriceQuoteLotsPerSol: cap,
    });
    if (onOrder && initialDepth) {
      const consumed = Array.from(initialDepth).flatMap(([price, lots]): OrderEvidence['consumed'] => {
        const used = lots - depth.get(price)!;
        return used > 0n ? [[quoteUsd(price), Number(used) / Number(scale)]] : [];
      });
      onOrder({ side, fill: summary, book: decisionBook(book), consumed });
    }
    return { ...fill, summary };
  }

  function executeLong(spec: CommonSpec, qualifyingBook: Book, onMatch?: MatchObserver,
    onOrder?: (order: OrderEvidence) => void): Omit<StrategyRun, 'variant' | 'commitment'> {
    const initial = { entry: null, exit: null, positionSol: 0, netPnlUsd: null };
    const mid = midpoint(qualifyingBook);
    if (!mid) return { ...initial, result: 'incomplete', reason: 'The entry benchmark is unavailable.' };
    const quantity = usdToQuoteLots(spec.notionalUsd) * scale / mid;
    if (quantity === 0n) return { ...initial, result: 'unfilled', reason: 'The target size is below one Phoenix lot.' };
    const entry = match(spec, 'buy', qualifyingBook, qualifyingBook.offsetMs, quantity, onMatch, onOrder);
    if (!entry) return { ...initial, result: 'incomplete', reason: 'The entry arrived without a fresh Phoenix book.' };
    if (entry.filled === 0n) return { ...initial, result: 'unfilled', entry: entry.summary, reason: 'The entry found no liquidity inside its price cap.' };
    const exitAt = qualifyingBook.offsetMs + spec.latencyMs + spec.holdMs;
    const exitBook = bookAt(exitAt);
    const exit = exitBook && match(spec, 'sell', exitBook, exitAt, entry.filled, onMatch, onOrder);
    const positionSol = Number(entry.filled - (exit?.filled ?? 0n)) / Number(scale);
    const ledger = { ...initial, entry: entry.summary, exit: exit?.summary ?? null, positionSol };
    if (!exit || positionSol > 0) return { ...ledger, result: 'incomplete', reason: exit ? 'The exit left residual exposure at the price cap.' : 'The exit lacked a fresh Phoenix book.' };
    return { ...ledger, result: 'closed', reason: 'The paper position closed under the agreed exit rule.', netPnlUsd: quoteUsd(exit.turnover - entry.turnover - entry.fee - exit.fee) };
  }

  function entryDepthPercent(spec: CommonSpec, book: Book) {
    const mid = midpoint(book);
    const target = usdToQuoteLots(spec.notionalUsd);
    if (!mid || target <= 0n) return;
    const cap = cappedPrice(mid, spec.capBps, tick, 'buy');
    let notional = 0n;
    for (const [price, volume] of visibleDepth(book.asks, cap, tick, 'buy', rules)) notional += price * volume / scale;
    return Number(notional) / Number(target) * 100;
  }

  function evaluateWindow<Opportunity>(
    spec: CommonSpec,
    range: { start: number; end: number; completeInside: boolean },
    challenger: Challenger<Opportunity>,
  ) {
    let assessment: ReturnType<Challenger<Opportunity>['assess']> | undefined;
    let qualifyingBook: Book | undefined;
    let checkedBooks = 0;
    for (const book of books) {
      if (book.offsetMs < range.start) continue;
      if (book.offsetMs >= range.end || (range.completeInside && book.offsetMs + spec.holdMs + 2 * spec.latencyMs >= range.end)) break;
      const previous = bookAt(book.offsetMs - spec.momentumWindowMs);
      const before = previous && midpoint(previous);
      const current = midpoint(book);
      if (before === undefined || current === undefined || before === 0n) continue;
      checkedBooks++;
      const momentumBps = Number(current - before) / Number(before) * 10_000;
      if (momentumBps < spec.momentumBps) continue;
      const at = startedAt + book.offsetMs;
      assessment = challenger.assess(at, momentumBps);
      qualifyingBook = book;
      break;
    }

    function run(variant: StrategyRun['variant']): StrategyRun {
      const commitment = createHash('sha256').update(JSON.stringify({ protocol: challenger.protocol, variant, spec })).digest('hex');
      const initial = { variant, commitment, entry: null, exit: null, positionSol: 0, netPnlUsd: null };
      if (!assessment || !qualifyingBook) return { ...initial, result: 'waiting', reason: 'The momentum trigger never fired on a usable book in this trial.' };
      if (variant === challenger.variant && assessment.gate) return { ...initial, ...assessment.gate };
      return { ...initial, ...executeLong(spec, qualifyingBook) };
    }

    return { opportunity: assessment?.opportunity ?? null, checkedBooks, runs: [run('momentum'), run(challenger.variant)] };
  }

  const snapshotBooks = books.filter(book => book.transport === 'http').length;
  const arrivals = books.slice(1).map((book, index) => book.offsetMs - books[index].offsetMs).sort((a, b) => a - b);
  const coverage: ForwardTrialReport['phoenix'] = {
    websocketBooks: books.length - snapshotBooks, snapshotBooks,
    p95GapMs: arrivals.at(Math.ceil(arrivals.length * 0.95) - 1) ?? null,
    intervalsOver1s: arrivals.filter(gap => gap > 1_000).length,
  };
  return { startedAt, endOffset, bookCount: books.length, coverage, evidenceSha256: hash.digest('hex'), evaluateWindow, books, bookAt, executeLong, match, scale, entryDepthPercent };
}

export async function evaluateStrategy(folder: string, spec: StrategySpec): Promise<StrategyReplayReport> {
  const spot = await loadSpotTape(join(folder, 'spot.ndjson'));
  const phoenix = await createTrialEvaluator(folder, spot.raw);
  const { opportunity, runs } = phoenix.evaluateWindow(spec, { start: 0, end: phoenix.endOffset + 1, completeInside: false },
    spotChallenger(spec, at => flowAsOf(spot.polls, at, spec, spot.header.intervalMs + 8_000)));
  return {
    protocol: 'paired-sol-trial-v1', spec, evidenceSha256: phoenix.evidenceSha256, market: 'SOL-PERP', durationMs: phoenix.endOffset,
    bookCount: phoenix.bookCount, spotPollCount: [...spot.polls.values()].flat().filter(poll => poll.status === 'ok').length,
    opportunity, qualification: 'insufficient-evidence', runs,
  };
}

export async function evaluateForward(folder: string, spec: StrategySpec): Promise<ForwardTrialReport> {
  const spot = await loadForwardSpot(join(folder, 'spot-stream.ndjson'));
  const phoenix = await createTrialEvaluator(folder, spot.raw);
  const ruleLock = createForwardLock(spec, 0);
  const savedLock = await readFile(join(folder, 'trial-lock.json'), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  let lockedBeforeCapture = false;
  if (savedLock) {
    const saved = JSON.parse(savedLock) as typeof ruleLock;
    if (saved?.protocol !== ruleLock.protocol || saved.windowMs !== ruleLock.windowMs || saved.commitment !== ruleLock.commitment ||
        JSON.stringify(parseStrategySpec(saved.spec)) !== JSON.stringify(spec) ||
        !Number.isSafeInteger(saved.lockedAt) || saved.lockedAt <= 0 || saved.lockedAt > Math.min(spot.startAt, phoenix.startedAt)) {
      throw new Error('The rule version does not match the lock recorded before capture.');
    }
    lockedBeforeCapture = true;
  }

  const paired = replayWindows(phoenix, spot, spec, ruleLock.windowMs, spotChallenger(spec, at => spot.flowAt(at, spec.flowWindowMs)));
  return {
    protocol: ruleLock.protocol, market: 'SOL-PERP', evidenceSha256: phoenix.evidenceSha256, ruleCommitment: ruleLock.commitment,
    lockedBeforeCapture, startedAt: paired.startedAt, windowMs: ruleLock.windowMs, phoenix: phoenix.coverage, spot: spot.stats,
    qualification: 'insufficient-evidence', trials: paired.trials,
    comparison: { comparableTrials: paired.comparableTrials, momentumPnlUsd: paired.momentumPnlUsd, spotFlowPnlUsd: paired.challengerPnlUsd },
  };
}

function replayWindows<Opportunity>(phoenix: Awaited<ReturnType<typeof createTrialEvaluator>>, input: { startAt: number; endAt: number },
  spec: CommonSpec, windowMs: number, check: Challenger<Opportunity>) {
  const startedAt = Math.max(input.startAt, phoenix.startedAt);
  const endedAt = Math.min(input.endAt, phoenix.startedAt + phoenix.endOffset);
  const warmup = Math.max(spec.momentumWindowMs, spec.flowWindowMs);
  const trials: { startAt: number; endAt: number; outcome: ForwardTrialReport['trials'][number]['outcome']; opportunity: Opportunity | null; runs: StrategyRun[] }[] = [];
  let baselineTotal = 0;
  let challengerTotal = 0;
  let comparableTrials = 0;
  for (let startAt = startedAt + warmup; startAt + windowMs <= endedAt; startAt += windowMs) {
    const endAt = startAt + windowMs;
    const { opportunity, checkedBooks, runs } = phoenix.evaluateWindow(spec, {
      start: startAt - phoenix.startedAt, end: endAt - phoenix.startedAt, completeInside: true,
    }, check);
    const [baseline, challenger] = runs;
    const comparable = baseline.result === 'closed' && (challenger.result === 'closed' || challenger.result === 'filtered');
    const outcome = comparable ? 'comparable' : !opportunity && checkedBooks ? 'no-signal' : 'insufficient-evidence';
    trials.push({ startAt, endAt, outcome, opportunity, runs });
    if (comparable) {
      comparableTrials++;
      baselineTotal += baseline.netPnlUsd ?? 0;
      challengerTotal += challenger.netPnlUsd ?? 0;
    }
  }

  return {
    startedAt, trials, comparableTrials, momentumPnlUsd: comparableTrials ? Number(baselineTotal.toFixed(6)) : null,
    challengerPnlUsd: comparableTrials ? Number(challengerTotal.toFixed(6)) : null,
  };
}

async function loadPerpSources(folder: string, pinnedRules?: ReplayMarketRules) {
  const [fills, contextRaw, live, basis] = await Promise.all([
    loadPhoenixFlow(join(folder, 'phoenix-fills.ndjson')), readFile(join(folder, 'perp-context.json'), 'utf8'),
    loadPhoenixLiveFills(join(folder, 'phoenix-live-fills.ndjson')),
    loadPhoenixBasis(join(folder, phoenixBasisFile)),
  ]);
  const inputs = [fills.raw, contextRaw, ...(live ? [live.raw] : []), ...(basis ? [basis.raw] : [])];
  const phoenix = await createTrialEvaluator(folder, JSON.stringify(inputs), pinnedRules);
  const flowAt = (at: number, windowMs: number) => {
    const primary = fills.flowAt(at, windowMs);
    return primary.status === 'usable' ? primary : live?.flowAt(at, windowMs) ?? primary;
  };
  return { fills, contextRaw, phoenix, flowAt, basis };
}

export async function evaluatePerpForward(folder: string, spec: PerpStrategySpec): Promise<PerpForwardReport> {
  const [{ fills, contextRaw, phoenix, flowAt }, lockRaw] = await Promise.all([
    loadPerpSources(folder), readFile(join(folder, 'trial-lock.json'), 'utf8'),
  ]);
  const lock = createPerpForwardLock(spec, 0);
  const saved = JSON.parse(lockRaw) as typeof lock;
  if (saved?.protocol !== lock.protocol || saved.windowMs !== lock.windowMs || saved.bookMaxAgeMs !== lock.bookMaxAgeMs ||
      saved.commitment !== lock.commitment || JSON.stringify(parsePerpStrategySpec(saved.spec)) !== JSON.stringify(spec) ||
      !Number.isSafeInteger(saved.lockedAt) || saved.lockedAt <= 0 || saved.lockedAt > Math.min(fills.startAt, phoenix.startedAt)) {
    throw new Error('The perp rule version does not match the lock recorded before capture.');
  }
  const context = JSON.parse(contextRaw) as CrossVenuePerpContext;
  if (context?.source !== 'CoinGecko' || !Number.isSafeInteger(context.receivedAt) ||
      (context.status !== 'unavailable' && (context.status !== 'available' || !Array.isArray(context.venues)))) throw new Error('Invalid perp market context.');

  const paired = replayWindows(phoenix, fills, spec, lock.windowMs, {
    variant: 'momentum-perp-flow', protocol: lock.protocol, assess(at, momentumBps) {
      const flow = flowAt(at, spec.flowWindowMs);
      const opportunity = { at, momentumBps, flow };
      return { opportunity, gate: perpFlowGate(flow, spec.minPerpUsd, spec.minBuyShare) };
    },
  });
  return {
    protocol: lock.protocol, market: 'SOL-PERP', spec, evidenceSha256: phoenix.evidenceSha256, ruleCommitment: lock.commitment,
    lockedBeforeCapture: true, startedAt: paired.startedAt, windowMs: lock.windowMs, phoenix: phoenix.coverage,
    context, flow: { ...fills.stats, recoveredTriggers: paired.trials.filter(trial => trial.opportunity?.flow.keptAfterFailedRefresh).length,
      ...(paired.trials.some(trial => trial.opportunity?.flow.source === 'phoenix-websocket') && {
        liveRecoveredTriggers: paired.trials.filter(trial => trial.opportunity?.flow.source === 'phoenix-websocket').length,
      }) },
    qualification: 'insufficient-evidence', trials: paired.trials,
    comparison: { comparableTrials: paired.comparableTrials, momentumPnlUsd: paired.momentumPnlUsd, perpFlowPnlUsd: paired.challengerPnlUsd },
  };
}

export async function loadStrategyLab(folder: string, spec: PerpStrategySpec, pinnedRules?: ReplayMarketRules) {
  const { fills, contextRaw, phoenix, flowAt, basis } = await loadPerpSources(folder, pinnedRules);
  const context = JSON.parse(contextRaw) as CrossVenuePerpContext;
  const tapeId = phoenix.evidenceSha256;
  const startedAt = Math.max(fills.startAt, phoenix.startedAt);
  const endedAt = Math.min(fills.endAt, phoenix.startedAt + phoenix.endOffset);
  const windowMs = createPerpForwardLock(spec, 0).windowMs;
  const bps = (value: number, reference: number) => (value - reference) / reference * 10_000;

  function observedMid(book: Book | undefined) {
    const mid = book && midpoint(book);
    return mid === undefined || mid <= 0n ? undefined : Number(mid);
  }

  function realizedVolatility(book: Book, lookbackMs: number) {
    let previous = observedMid(phoenix.bookAt(book.offsetMs - lookbackMs));
    if (!previous) return;
    let variance = 0;
    for (let offset = book.offsetMs - lookbackMs + 1_000; offset <= book.offsetMs; offset += 1_000) {
      const current = observedMid(offset === book.offsetMs ? book : phoenix.bookAt(offset));
      if (!current) return;
      variance += Math.log(current / previous) ** 2;
      previous = current;
    }
    return Math.sqrt(variance) * 10_000;
  }

  const flowCache = new Map<string, ReturnType<typeof flowAt>>();
  function recordedFlow(book: Book, windowMs: number) {
    const key = book.offsetMs + ':' + windowMs;
    const cached = flowCache.get(key);
    if (cached) return cached;
    const flow = flowAt(phoenix.startedAt + book.offsetMs, windowMs);
    flowCache.set(key, flow);
    return flow;
  }

  function baseChecks(draft: LabDraft, book: Book): SignalReading[] | undefined {
    const current = observedMid(book);
    if (!current) return;
    const offset = book.offsetMs;
    const price = (name: string, value: number, operator: SignalReading['operator'], threshold: number) =>
      thresholdCheck(name, 'bps', 'Phoenix book', value, operator, threshold);
    if (draft.kind === 'flow' || draft.kind === 'momentum-flow') {
      const flow = recordedFlow(book, 20_000);
      if (flow.status !== 'usable') return;
      const checks = [thresholdCheck('20s taker volume', 'USD', 'Phoenix fills', flow.volumeUsd ?? 0, 'gte', 1_000),
        thresholdCheck('20s taker buy share', '%', 'Phoenix fills', (flow.buyShare ?? 0) * 100, 'gte', draft.threshold)];
      if (draft.kind === 'flow') return checks;
      const before = observedMid(phoenix.bookAt(offset - 4_000));
      return before ? [price('4s midpoint return', bps(current, before), 'gte', 2), ...checks] : undefined;
    }
    if (draft.kind === 'imbalance') {
      const bid = book.bids[0]?.[0];
      const ask = book.asks[0]?.[0];
      if (!bid || !ask) return;
      const bidDepth = book.bids.slice(0, 5).reduce((sum, [, size]) => sum + size, 0);
      const askDepth = book.asks.slice(0, 5).reduce((sum, [, size]) => sum + size, 0);
      if (!bidDepth || !askDepth) return;
      return [thresholdCheck('Bid share of top-five depth', '%', 'Phoenix book', bidDepth / (bidDepth + askDepth) * 100, 'gte', draft.threshold),
        price('Spread from best bid', bps(ask, bid), 'lte', 8)];
    }
    if (draft.kind === 'breakout') {
      const initial = observedMid(phoenix.bookAt(offset - 8_000));
      if (!initial) return;
      const previous = phoenix.books.filter(item => item.offsetMs >= offset - 8_000 && item.offsetMs < offset);
      if ([2_000, 4_000, 6_000].some(ago => observedMid(phoenix.bookAt(offset - ago)) === undefined)) return;
      const high = previous.reduce((max, item) => Math.max(max, observedMid(item) ?? 0), initial);
      return [price('Change above 8s high', bps(current, high), 'gte', draft.threshold)];
    }
    if (draft.kind === 'rebound') {
      const before = observedMid(phoenix.bookAt(offset - 5_000));
      const trough = observedMid(phoenix.bookAt(offset - 1_000));
      if (!before || !trough) return;
      return [price('4s pullback', bps(trough, before), 'lte', -draft.threshold), price('1s rebound', bps(current, trough), 'gte', 0.5)];
    }
    const before = observedMid(phoenix.bookAt(offset - 4_000));
    return before ? [price('4s midpoint return', bps(current, before), 'gte', draft.threshold)] : undefined;
  }

  function crossVenueBasis(at: number) {
    const maxAgeMs = 900_000;
    if (context.status !== 'available' || context.receivedAt > at || at - context.receivedAt > maxAgeMs) return;
    const venues = new Map<string, number>();
    for (const venue of context.venues) {
      if (venue.lastTradeAt <= context.receivedAt && at - venue.lastTradeAt <= maxAgeMs &&
        venue.basis !== null && Number.isFinite(venue.basis)) venues.set(venue.exchange, venue.basis);
    }
    if (venues.size < 3) return;
    const values = [...venues.values()];
    return (Math.max(...values) - Math.min(...values)) * 100;
  }

  function metricValue(book: Book, query: LabMetricQuery): number | undefined {
    const bid = book.bids[0]?.[0];
    const ask = book.asks[0]?.[0];
    switch (query.metric) {
      case crossVenueBasisMetric: return crossVenueBasis(phoenix.startedAt + book.offsetMs);
      case 'realized_volatility_bps': return realizedVolatility(book, query.lookbackMs ?? 20_000);
      case 'mark_to_index_basis_bps': {
        const pair = basis?.at(book.receivedAt);
        return pair && bps(pair.mark, pair.index);
      }
      case 'spread_bps': return bid && ask ? (ask - bid) / ((bid + ask) / 2) * 10_000 : undefined;
      case 'mid_return_bps': {
        const current = observedMid(book);
        const prior = observedMid(phoenix.bookAt(book.offsetMs - (query.lookbackMs ?? 4_000)));
        return current && prior ? bps(current, prior) : undefined;
      }
      case 'bid_depth_share_pct': {
        const bids = book.bids.slice(0, 5).reduce((sum, [, size]) => sum + size, 0);
        const asks = book.asks.slice(0, 5).reduce((sum, [, size]) => sum + size, 0);
        return bids && asks ? bids / (bids + asks) * 100 : undefined;
      }
      case 'entry_depth_to_target_pct': return phoenix.entryDepthPercent(spec, book);
      case 'taker_buy_share_pct':
      case 'taker_volume_usd': {
        const flow = recordedFlow(book, query.lookbackMs ?? 20_000);
        if (flow.status !== 'usable') return;
        if (query.metric === 'taker_volume_usd') return flow.volumeUsd ?? undefined;
        if (flow.volumeUsd && flow.buyShare !== null) return flow.buyShare * 100;
        return undefined;
      }
    }
  }

  function entrySignal(draft: LabDraft, book: Book) {
    const readings = baseChecks(draft, book);
    if (!readings) return { passes: undefined };
    const base = readings.every(check => check.passed);
    if (!draft.conditions?.length) return { passes: base, readings };
    const conditions: NonNullable<LabDecision['conditionEvidence']>['conditions'] = [];
    for (const rule of draft.conditions) {
      const observed = metricValue(book, rule);
      if (observed === undefined || !Number.isFinite(observed)) return { passes: undefined };
      const metric = labMetrics[rule.metric];
      const name = metric.name + (rule.lookbackMs ? ` (${rule.lookbackMs / 1000}s)` : '');
      const reading = thresholdCheck(name, metric.unit, metric.source, observed, rule.operator, rule.threshold);
      conditions.push({ ...rule, observed, passed: reading.passed });
      readings.push(reading);
    }
    const passes = conditions.every(rule => rule.passed);
    return { passes: base && passes, blocked: base && !passes, readings,
      evidence: { observedAt: phoenix.startedAt + book.offsetMs, conditions } };
  }

  const entryStrategy: MarketStrategy<Book, LabDraft, ReturnType<typeof entrySignal>> = {
    decide: (book, draft) => entrySignal(draft, book),
  };

  function decide(draft: LabDraft, index: number, observations: { book: Book; signals: ReturnType<typeof entrySignal>[] }[], onMatch?: MatchObserver,
    onDecision?: (traces: DecisionTrace[]) => void): LabDecision {
    const identity = { kind: draft.kind, ...(draft.variantId && { variantId: draft.variantId }) };
    let firstBlocked: LabDecision['conditionEvidence'];
    let skipped: DecisionTrace | undefined;
    let firstRuleBlock: DecisionTrace | undefined;
    for (const { book, signals } of observations) {
      const signal = signals[index];
      if (signal.blocked) firstBlocked ??= signal.evidence;
      const trace = onDecision && signal.readings && { at: phoenix.startedAt + book.offsetMs, book: decisionBook(book), signals: signal.readings };
      if (trace) {
        skipped ??= trace;
        if (signal.blocked) firstRuleBlock ??= trace;
      }
      if (!signal.passes) continue;
      const orders: DecisionTrace[] = [];
      const result = phoenix.executeLong(spec, book, onMatch, trace ? order => orders.push({ ...trace, order }) : undefined);
      if (trace) onDecision?.(orders.length ? orders : [trace]);
      return { ...identity, result: result.result === 'closed' ? 'closed' : 'unscored', reason: result.reason,
        netPnlUsd: result.netPnlUsd, feesUsd: (result.entry?.feeUsd ?? 0) + (result.exit?.feeUsd ?? 0), entry: result.entry, exit: result.exit,
        remainingExposureSol: result.positionSol, ...(signal.evidence && { conditionEvidence: signal.evidence }) };
    }
    const reason = firstBlocked ? 'Added conditions blocked the base entry signal.' : observations.length
      ? `No entry on ${observations.length} shared observations.` : 'No observation met the coverage requirements for every selected rule.';
    const trace = firstRuleBlock ?? skipped;
    if (trace) onDecision?.([trace]);
    return { ...identity, result: observations.length ? 'flat' : 'unscored', reason,
      netPnlUsd: null, feesUsd: 0, entry: null, exit: null, ...(firstBlocked && { conditionEvidence: firstBlocked }) };
  }

  function evaluate(drafts: LabDraft[], commitment: string, lockedAt: number,
    onMatch?: (windowStartedAt: number, reference: string, leg: 'entry' | 'exit', match: SimulatedMatch) => void,
    onDecision?: DecisionObserver): LabReport {
    const windows: LabReport['windows'] = [];
    for (let startAt = startedAt + 20_000; startAt + windowMs <= endedAt; startAt += windowMs) {
      const endAt = startAt + windowMs - spec.holdMs - 2 * spec.latencyMs;
      const books = phoenix.books.filter(book => phoenix.startedAt + book.offsetMs >= startAt && phoenix.startedAt + book.offsetMs < endAt);
      const observations = books.map(book => ({ book, signals: drafts.map(draft => entryStrategy.decide(book, draft)) }))
        .filter(row => row.signals.every(signal => signal.passes !== undefined));
      const decisions = drafts.map((draft, index) => decide(draft, index, observations,
        onMatch && ((leg, match) => onMatch(startAt, labVariantRef(draft), leg, match)),
        onDecision && (traces => onDecision(startAt, index, traces))));
      const comparable = decisions.some(decision => decision.result === 'closed') && decisions.every(decision => decision.result !== 'unscored');
      windows.push({ startAt, comparable, observations: observations.length, decisions });
    }
    const comparableWindows = windows.filter(window => window.comparable).length;
    const series = drafts.map((draft, index) => {
      let total = 0;
      let peak = 0;
      let drawdown = 0;
      let feesUsd = 0;
      let closed = 0;
      let flat = 0;
      const cumulativeUsd = windows.map(window => {
        if (window.comparable) {
          const decision = window.decisions[index];
          total += decision.netPnlUsd ?? 0;
          feesUsd += decision.feesUsd;
          if (decision.result === 'closed') closed++;
          else flat++;
          peak = Math.max(peak, total);
          drawdown = Math.max(drawdown, peak - total);
        }
        return total;
      });
      return { draft, cumulativeUsd, netPnlUsd: comparableWindows ? total : null, drawdownUsd: comparableWindows ? drawdown : null, feesUsd, closed, flat };
    });
    return { protocol: 'strategy-lab-replay-v1', tapeId, commitment, lockedAt, market: 'SOL-PERP', startedAt,
      windowMs, bookMaxAgeMs: 1_000, comparableWindows, context, windows, series };
  }
  function features() {
    const books = phoenix.books.slice(-24).map(book => ({ receivedAt: phoenix.startedAt + book.offsetMs,
      midpoint: book.bids[0] && book.asks[0] ? (book.bids[0][0] + book.asks[0][0]) / 2 : null,
      bidDepth: book.bids.slice(0, 5).reduce((sum, [, size]) => sum + size, 0),
      askDepth: book.asks.slice(0, 5).reduce((sum, [, size]) => sum + size, 0),
    }));
    return { market: 'SOL-PERP', tapeId, from: startedAt, to: endedAt, books, flow: flowAt(endedAt, 20_000), context,
      marketStatsFrames: basis?.frames ?? 0 };
  }
  function inspectMetrics(queries: LabMetricQuery[]) {
    const eligible = phoenix.books.filter(book => phoenix.startedAt + book.offsetMs >= startedAt + 20_000 &&
      phoenix.startedAt + book.offsetMs <= endedAt);
    const stride = Math.max(1, Math.ceil(eligible.length / 128));
    const sample = eligible.filter((_book, index) => index % stride === 0);
    return { market: 'SOL-PERP', tapeId, notionalUsd: spec.notionalUsd, capBps: spec.capBps, from: startedAt, to: endedAt,
      sampledObservations: sample.length, metrics: queries.map(query => {
        const values = sample.map(book => metricValue(book, query)).filter((value): value is number =>
          value !== undefined && Number.isFinite(value)).sort((left, right) => left - right);
        const percentile = (p: number) => values.length ? values[Math.floor((values.length - 1) * p)] : null;
        return { ...query, usableObservations: values.length, p10: percentile(0.1), median: percentile(0.5), p90: percentile(0.9) };
      }) };
  }

  function continuous(drafts: LabDraft[], selected: string) {
    const firstAt = startedAt + 20_000;
    const entryTimes: number[] = [];
    const observations = new Map<number, { coveredObservations: number; ruleSkips: number; blockedCondition?: LabDecision['conditionEvidence'] }>();
    for (const [index, book] of phoenix.books.entries()) {
      const at = phoenix.startedAt + book.offsetMs;
      if (at < firstAt || at > endedAt || phoenix.books[index + 1]?.offsetMs === book.offsetMs) continue;
      const signals = drafts.map(draft => ({ reference: labVariantRef(draft), ...entryStrategy.decide(book, draft) }));
      if (signals.some(signal => signal.passes === undefined)) continue;
      const active = signals.find(signal => signal.reference === selected);
      const startAt = firstAt + Math.floor((at - firstAt) / windowMs) * windowMs;
      const window = observations.get(startAt) ?? { coveredObservations: 0, ruleSkips: 0 };
      window.coveredObservations++;
      if (active?.passes) entryTimes.push(at);
      if (active?.blocked) {
        window.ruleSkips++;
        window.blockedCondition ??= active.evidence;
      }
      observations.set(startAt, window);
    }
    const matchOrder = (side: 'buy' | 'sell', decisionAt: number, quantity?: bigint) => {
      const offset = decisionAt - phoenix.startedAt;
      const book = phoenix.bookAt(offset);
      const mid = book && midpoint(book);
      if (!book || !mid || decisionAt + spec.latencyMs > endedAt) return;
      const requested = quantity ?? usdToQuoteLots(spec.notionalUsd) * phoenix.scale / mid;
      if (requested === 0n) return;
      let output: SimulatedMatch | undefined;
      phoenix.match(spec, side, book, offset, requested, (_leg, matched) => { output = matched; });
      return output;
    };
    return { firstAt, endedAt, windowMs, entryTimes, observations, matchOrder };
  }
  return { tapeId, endedAt, captureStartedAt: Math.min(fills.startAt, phoenix.startedAt, basis?.startedAt ?? Infinity), evaluate, features, inspectMetrics, continuous };
}

export type ContinuousMarketReplay = ReturnType<Awaited<ReturnType<typeof loadStrategyLab>>['continuous']>;
