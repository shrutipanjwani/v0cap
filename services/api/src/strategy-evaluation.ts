import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { feeRateToMicro, usdToQuoteLots } from '@ellipsis-labs/rise';
import { labMetrics, labVariantRef, marketBase } from '@market-reps/arena-contract';
import type { ArenaMarket, CrossVenuePerpContext, ForwardTrialReport, PerpFlowEvidence, PerpForwardReport, PerpStrategySpec, SpotFlowEvidence, StrategyFill, StrategyReplayReport, StrategyRun, StrategySpec } from '@market-reps/arena-contract';
import type { DecisionTrace, LabDecision, LabDraft, LabMetricQuery, LabReport, PairedDecision, PairedSide, ReplayMarketRules, SignalTrace, SignalReading, ThesisVariant, UnpricedDecisionOrder } from '@market-reps/arena-contract';
import { loadPhoenixLiveFills, readBookTape, readOrderedPhoenixMarket } from '@market-reps/execution/phoenix/tape';
import type { TapeEvent, TapeHeader } from '@market-reps/execution/phoenix/tape';
import { entryDepthPercent, phoenixMetric, cappedPrice, compilePhoenixSignalGraph, fillDisplayedDepth, midpoint, midpointNodeId, midpointReturnBps, quoteUsd, replayCappedSlices, visibleDepth } from '@market-reps/execution/phoenix';
import { maxReplayNotionalUsd, readRecordedReplayRules } from './fill-replay.ts';
import { createForwardLock, createPerpForwardLock } from './forward-protocol.ts';
import { buildLabSignalGraph } from './lab-signal-graph.ts';
import { loadForwardSpot } from './forward-spot-evidence.ts';
import { perpFlowGate } from './perp-cohort.ts';
import { loadPhoenixBasis, phoenixBasisFile } from './phoenix-basis.ts';
import { loadPhoenixFlow } from './phoenix-flow.ts';
import { spotPools } from './spot-trades.ts';
import type { SpotPoll, SpotTapeEnd, SpotTapeHeader } from './spot-trades.ts';
import { startDirectionalLoop } from '@market-reps/execution';
import type { DirectionalEvent, DirectionalIntent, DirectionalProposal, MarketStrategy, OrderIntent, OrderSide } from '@market-reps/execution';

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
export type PaperSlice = { leg: 'entry' | 'exit'; filled: bigint; turnover: bigint; fee: bigint; blocked: boolean };
type OrderEvidence = NonNullable<DecisionTrace['order']>;
type UnpricedObserver = (order: UnpricedDecisionOrder) => void;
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

function lastIndexAt<T>(items: readonly T[], at: number, timestamp: (item: T) => number) {
  let start = 0;
  let end = items.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (timestamp(items[middle]) <= at) start = middle + 1;
    else end = middle;
  }
  return start - 1;
}

function latestAt<T>(items: readonly T[], at: number, timestamp: (item: T) => number) {
  return items[lastIndexAt(items, at, timestamp)];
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

async function createTrialEvaluator(folder: string, externalRaw: string, pinnedRules?: ReplayMarketRules, symbol = 'SOL',
  ordered?: Awaited<ReturnType<typeof readOrderedPhoenixMarket>>) {
  const hash = createHash('sha256').update(externalRaw);
  const books: Book[] = [];
  const gaps: { after: number; until?: number }[] = [];
  let header: TapeHeader | undefined;
  let endOffset = 0;
  let gap: (typeof gaps)[number] | undefined;
  for await (const record of ordered ? [ordered.header, ...ordered.books] : readBookTape(join(folder, 'phoenix.ndjson'), symbol)) {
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
  const capturedRules = await readRecordedReplayRules(join(folder, 'phoenix-market-rules.json')).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if ((ordered || symbol !== 'SOL') && !capturedRules ||
      pinnedRules && capturedRules && JSON.stringify(pinnedRules) !== JSON.stringify(capturedRules)) {
    throw new Error('Market rules are missing or differ from the forward lock.');
  }
  const rules = pinnedRules ?? capturedRules ?? await readRecordedReplayRules();
  if (rules.symbol !== header.symbol || rules.capturedAt > startedAt) throw new Error('Market rules do not predate the Phoenix tape.');
  hash.update(JSON.stringify(rules));

  const scale = 10n ** BigInt(rules.baseLotsDecimals);
  const tick = BigInt(rules.tickSize) * scale;
  const feeRate = BigInt(feeRateToMicro(rules.takerFee));
  const freshBookMs = Math.min(header.bookTimeoutMs, 1_000);
  function bookCoverage(offset: number): { book?: Book; reason?: UnpricedDecisionOrder['reason'] } {
    if (offset < 0 || offset > endOffset) return { reason: 'outside-tape' };
    const book = latestAt(books, offset, item => item.offsetMs);
    if (gaps.some(item => offset > item.after && (item.until === undefined || offset < item.until))) return { book, reason: 'book-gap' };
    if (!book) return { reason: 'no-book' };
    return offset - book.offsetMs <= freshBookMs ? { book } : { book, reason: 'stale-book' };
  }

  function bookAt(offset: number) {
    const { book, reason } = bookCoverage(offset);
    if (!reason) return book;
  }

  function unpricedOrder(side: OrderSide, stage: UnpricedDecisionOrder['stage'], offset: number, quantity: bigint,
    limitUsd: number | null, coverage: ReturnType<typeof bookCoverage>): UnpricedDecisionOrder {
    const { book, reason } = coverage;
    return { side, stage, at: startedAt + offset, reason: reason ?? 'missing-midpoint',
      requestedBase: Number(quantity) / Number(scale), limitUsd,
      ...(book && { lastBook: { frame: decisionBook(book), ageMs: offset - book.offsetMs } }) };
  }

  function takerOrder(spec: CommonSpec, side: OrderSide, decision: Book, baseLots: bigint): OrderIntent | undefined {
    const mid = midpoint(decision);
    if (mid === undefined) return;
    return { policy: 'ioc', side, baseLots, limitPriceQuoteLotsPerSol: cappedPrice(mid, spec.capBps, tick, side) };
  }

  function directionalTerms(spec: CommonSpec, side: OrderSide, book: Book, quantity: bigint) {
    const order = quantity > 0n && takerOrder(spec, side, book, quantity);
    if (order) return { requestedBaseLots: String(order.baseLots), limitPriceQuoteLotsPerUnit: String(order.limitPriceQuoteLotsPerSol) };
  }

  function match(spec: CommonSpec, side: OrderSide, decision: Book, decisionOffset: number, quantity: bigint, onMatch?: MatchObserver,
    onOrder?: (order: OrderEvidence) => void, onUnpriced?: UnpricedObserver) {
    const intent = takerOrder(spec, side, decision, quantity);
    if (!intent) {
      onUnpriced?.(unpricedOrder(side, 'pricing', decisionOffset, quantity, null, { book: decision }));
      return;
    }
    const arrivalOffset = decisionOffset + spec.latencyMs;
    const coverage = spec.latencyMs === 0 ? { book: decision } : bookCoverage(arrivalOffset);
    const { book, reason } = coverage;
    const { limitPriceQuoteLotsPerSol: cap, baseLots } = intent;
    if (!book || reason) {
      onUnpriced?.(unpricedOrder(side, 'arrival', arrivalOffset, quantity, quoteUsd(cap), coverage));
      return;
    }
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
    onOrder?: (order: OrderEvidence) => void, onUnpriced?: UnpricedObserver): Omit<StrategyRun, 'variant' | 'commitment'> {
    const initial = { entry: null, exit: null, positionSol: 0, netPnlUsd: null };
    const mid = midpoint(qualifyingBook);
    if (!mid) return { ...initial, result: 'incomplete', reason: 'The entry benchmark is unavailable.' };
    const quantity = usdToQuoteLots(spec.notionalUsd) * scale / mid;
    if (quantity === 0n) return { ...initial, result: 'unfilled', reason: 'The target size is below one Phoenix lot.' };
    const entryAt = startedAt + qualifyingBook.offsetMs;
    const engine = startDirectionalLoop(entryAt, spec, ({ leg, decisionAt, reduceBaseLots }) => {
      const book = leg === 'entry' ? qualifyingBook : bookAt(decisionAt - startedAt);
      return book && directionalTerms(spec, leg === 'entry' ? 'buy' : 'sell', book, reduceBaseLots ?? quantity);
    });
    const dispatch = (event: DirectionalEvent, at: number) => engine.ingest(engine.next(event, at));
    function fill(intent: DirectionalIntent, book: Book | undefined, lots: bigint) {
      dispatch({ kind: 'timer', action: 'arrival' }, intent.arrivalAt);
      const result = book && match(spec, intent.leg === 'entry' ? 'buy' : 'sell', book, intent.decisionAt - startedAt,
        lots, onMatch, onOrder, onUnpriced);
      dispatch({ kind: 'account', orderId: intent.orderId, filledBaseLots: String(result?.filled ?? 0n) }, intent.arrivalAt);
      return result;
    }
    const entryIntent = dispatch({ kind: 'market', windowAt: entryAt }, entryAt);
    if (entryIntent.kind !== 'intent') throw new Error('The directional entry did not produce an intent.');
    const entry = fill(entryIntent.intent, qualifyingBook, quantity);
    if (!entry) return { ...initial, result: 'incomplete', reason: 'The entry arrived without a fresh Phoenix book.' };
    if (entry.filled === 0n) return { ...initial, result: 'unfilled', entry: entry.summary, reason: 'The entry found no liquidity inside its price cap.' };
    const scheduledExitAt = engine.exitDueAt;
    const exitAt = scheduledExitAt - startedAt;
    const exitIntent = dispatch({ kind: 'timer', action: 'exit' }, scheduledExitAt);
    if (exitIntent.kind !== 'intent') throw new Error('The directional exit did not produce an intent.');
    const exitCoverage = bookCoverage(exitAt);
    const exitBook = exitCoverage.reason ? undefined : exitCoverage.book;
    if (!exitBook) onUnpriced?.(unpricedOrder('sell', 'pricing', exitAt, entry.filled, null, exitCoverage));
    const exit = fill(exitIntent.intent, exitBook, entry.filled);
    const positionSol = Number(engine.position) / Number(scale);
    const ledger = { ...initial, entry: entry.summary, exit: exit?.summary ?? null, positionSol };
    if (!exit || positionSol > 0) return { ...ledger, result: 'incomplete', reason: exit ? 'The exit left residual exposure at the price cap.' : 'The exit lacked a fresh Phoenix book.' };
    return { ...ledger, result: 'closed', reason: 'The paper position closed under the agreed exit rule.', netPnlUsd: quoteUsd(exit.turnover - entry.turnover - entry.fee - exit.fee) };
  }

  function sliceLeg(spec: CommonSpec, side: OrderSide, offset: number, quantity: bigint, count: number, intervalMs: number,
    windowEnd: number, reference?: Book): PaperSlice[] {
    if (quantity <= 0n) return [];
    const intent = reference && takerOrder(spec, side, reference, quantity);
    const leg = side === 'buy' ? 'entry' : 'exit';
    if (!intent) return [{ leg, filled: 0n, turnover: 0n, fee: 0n, blocked: true }];
    const decisionsAt = Array.from({ length: count }, (_, index) => offset + index * intervalMs);
    const firstArrival = offset + spec.latencyMs;
    const lastArrival = firstArrival + (count - 1) * intervalMs;
    const cursor = (at: number) => lastIndexAt(books, at, book => book.offsetMs);
    const frames = books.slice(Math.max(0, cursor(firstArrival)), cursor(lastArrival) + 1);
    return replayCappedSlices({ side, cap: intent.limitPriceQuoteLotsPerSol, quantity, decisionsAt, latencyMs: spec.latencyMs,
      frames, bookAt: arrival => arrival < windowEnd ? bookAt(arrival) : undefined, rules, tick, scale, feeRate })
      .map(({ book, filled, turnover, fee }) => ({ leg, filled, turnover, fee, blocked: !book }));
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
  return { rules, startedAt, endOffset, freshBookMs, bookCount: books.length, coverage, evidenceSha256: hash.digest('hex'), evaluateWindow,
    books, bookAt, bookCoverage, unpricedOrder, executeLong, sliceLeg, match, directionalTerms, scale };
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

type TracePacket = { sequence: number; receivedAt: number; kind: string; bookSequence?: number };
async function loadPerpSources(folder: string, pinnedRules?: ReplayMarketRules, symbol = 'SOL', packets?: TracePacket[]) {
  const [fills, contextRaw, ordered, basis] = await Promise.all([
    loadPhoenixFlow(join(folder, 'phoenix-fills.ndjson'), symbol), readFile(join(folder, 'perp-context.json'), 'utf8'),
    readOrderedPhoenixMarket(folder, symbol, packets && (packet => {
      const event = packet.event;
      packets.push({ sequence: packet.sequence, receivedAt: packet.receivedAt,
        kind: event.kind === 'timer' ? 'Timer' : event.kind + ' / ' + event.frame.kind,
        ...(event.kind === 'book' && event.frame.kind === 'book' && { bookSequence: event.frame.sequence }) });
    })),
    loadPhoenixBasis(join(folder, phoenixBasisFile), symbol),
  ]);
  if (packets && !ordered) {
    for await (const frame of readBookTape(join(folder, 'phoenix.ndjson'), symbol)) {
      if (frame.kind !== 'header') packets.push({ sequence: frame.sequence, receivedAt: frame.receivedAt, kind: 'book / ' + frame.kind,
        ...(frame.kind === 'book' && { bookSequence: frame.sequence }) });
    }
  }
  const live = ordered?.live ?? await loadPhoenixLiveFills(join(folder, 'phoenix-live-fills.ndjson'), symbol);
  const inputs = [fills.raw, contextRaw, ...(live ? [live.raw] : []), ...(basis ? [basis.raw] : []), ...(ordered ? [ordered.sha256] : [])];
  const phoenix = await createTrialEvaluator(folder, JSON.stringify(inputs), pinnedRules, symbol, ordered);
  const flowAt = (at: number, windowMs: number): PerpFlowEvidence => {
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

export async function loadStrategyLab(folder: string, spec: PerpStrategySpec, pinnedRules?: ReplayMarketRules, market: ArenaMarket = 'SOL-PERP', entryCutoffAt?: number, trace = false) {
  const packets: TracePacket[] | undefined = trace ? [] : undefined;
  const { fills, contextRaw, phoenix, flowAt, basis } = await loadPerpSources(folder, pinnedRules, marketBase(market), packets);
  const context = JSON.parse(contextRaw) as CrossVenuePerpContext & { market?: ArenaMarket };
  if ((context.market ?? 'SOL-PERP') !== market) throw new Error('CoinGecko evidence belongs to a different market.');
  const tapeId = phoenix.evidenceSha256;
  const startedAt = Math.max(fills.startAt, phoenix.startedAt);
  const bookEndedAt = phoenix.startedAt + phoenix.endOffset;
  const decisionEnd = Math.min(fills.endAt, bookEndedAt, entryCutoffAt ?? Infinity);
  const endedAt = entryCutoffAt === undefined ? decisionEnd : bookEndedAt;
  const windowMs = createPerpForwardLock(spec, 0).windowMs;
  const bps = (value: number, reference: number) => (value - reference) / reference * 10_000;

  function observedMid(book: Book | undefined) {
    const mid = book && midpoint(book);
    return mid === undefined || mid <= 0n ? undefined : Number(mid);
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
    const momentum = midpointReturnBps(book, phoenix.bookAt(offset - 4_000));
    return momentum === undefined ? undefined : [price('4s midpoint return', momentum, 'gte', draft.threshold)];
  }

  function metricValue(book: Book, query: LabMetricQuery) {
    return phoenixMetric(book, query, {
      at: phoenix.startedAt + book.offsetMs, prior: ago => phoenix.bookAt(book.offsetMs - ago),
      entryDepth: () => entryDepthPercent(spec, book, phoenix.rules), basis: () => basis?.at(book.receivedAt),
      flow: ago => recordedFlow(book, ago), context,
    });
  }

  const graphs = new WeakMap<LabDraft, { definition: NonNullable<ReturnType<typeof buildLabSignalGraph>>;
    executor: ReturnType<typeof compilePhoenixSignalGraph> } | null>();

  function graphFor(draft: LabDraft) {
    let graph = graphs.get(draft);
    if (graph === undefined) {
      const definition = buildLabSignalGraph([draft]);
      graph = definition ? { definition, executor: compilePhoenixSignalGraph(definition) } : null;
      graphs.set(draft, graph);
    }
    return graph;
  }
  function entrySignal(draft: LabDraft, book: Book) {
    const graph = graphFor(draft);
    if (graph) {
      const { values, outputs: [result] } = graph.executor.evaluate(book, lookback => phoenix.bookAt(book.offsetMs - lookback), query => metricValue(book, query));
      if (result.passes === null) return { passes: undefined };
      const readings = [thresholdCheck('4s midpoint return', 'bps', 'Phoenix book', values[midpointNodeId(4_000)] as number, 'gte', draft.threshold)];
      if (!draft.conditions?.length) return { passes: result.passes, readings };

      const conditions = draft.conditions.map((rule, index) => {
        const { name, unit, source } = labMetrics[rule.metric];
        const label = name + (rule.lookbackMs ? ` (${rule.lookbackMs / 1000}s)` : '');
        const gate = graph.definition.nodes.find(node => node.id === graph.definition.outputs[0].conditions[index]);
        if (gate?.op !== 'threshold') throw new Error('Missing frozen signal threshold.');
        const observed = values[gate.input] as number;
        const passed = values[gate.id] === true;
        readings.push({ name: label, unit, source, observed, operator: rule.operator, threshold: rule.threshold, passed });
        return { ...rule, observed, passed };
      });
      return { passes: result.passes, blocked: result.blocked, readings,
        evidence: { observedAt: phoenix.startedAt + book.offsetMs, conditions } };
    }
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
    onDecision?: (traces: DecisionTrace[]) => void, onUnpriced?: UnpricedObserver, independent = false): LabDecision {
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
      const result = phoenix.executeLong(spec, book, onMatch, trace ? order => orders.push({ ...trace, order }) : undefined, onUnpriced);
      if (trace) onDecision?.(orders.length ? orders : [trace]);
      return { ...identity, result: result.result === 'closed' ? 'closed' : 'unscored', reason: result.reason,
        netPnlUsd: result.netPnlUsd, feesUsd: (result.entry?.feeUsd ?? 0) + (result.exit?.feeUsd ?? 0), entry: result.entry, exit: result.exit,
        remainingExposureSol: result.positionSol, ...(signal.evidence && { conditionEvidence: signal.evidence }) };
    }
    const reason = firstBlocked ? 'Added conditions blocked the base entry signal.' : observations.length
      ? `No entry on ${observations.length} ${independent ? 'usable' : 'shared'} observations.` : independent
        ? 'This rule had no observations with its required inputs.' : 'No observation met the coverage requirements for every selected rule.';
    const trace = firstRuleBlock ?? skipped;
    if (trace) onDecision?.([trace]);
    return { ...identity, result: observations.length ? 'flat' : 'unscored', reason,
      netPnlUsd: null, feesUsd: 0, entry: null, exit: null, ...(firstBlocked && { conditionEvidence: firstBlocked }) };
  }

  function windowObservations(drafts: LabDraft[], startAt: number, independent = false) {
    const endAt = startAt + windowMs - spec.holdMs - 2 * spec.latencyMs;
    return phoenix.books.filter(book => phoenix.startedAt + book.offsetMs >= startAt && phoenix.startedAt + book.offsetMs < endAt)
      .map(book => ({ book, signals: drafts.map(draft => entryStrategy.decide(book, draft)) }))
      .filter(row => independent || row.signals.every(signal => signal.passes !== undefined));
  }

  function compareWindow(variants: ThesisVariant[], startAt: number, left: number, right: number, independent = false): PairedDecision {
    const drafts = variants.map(variant => variant.draft);
    const observations = windowObservations(drafts, startAt, independent);
    const shared = observations.find(row => row.signals[left].passes || row.signals[right].passes) ??
      observations.find(row => !!row.signals[left].blocked !== !!row.signals[right].blocked) ?? observations[0];
    function side(index: number): PairedSide {
      const orders: OrderEvidence[] = [];
      const unpricedOrders: UnpricedDecisionOrder[] = [];
      let decisionSignal: PairedSide['decisionSignal'];
      const eligible = independent ? observations.filter(row => row.signals[index].passes !== undefined) : observations;
      const decision = decide(drafts[index], index, eligible, undefined, traces => {
        const actual = traces[0];
        if (actual) decisionSignal = { at: actual.at, readings: actual.signals };
        for (const trace of traces) if (trace.order) orders.push(trace.order);
      }, order => unpricedOrders.push(order), independent);
      return { variant: variants[index], decision, orders,
        signals: shared?.signals[index].readings ?? [], signalPass: shared?.signals[index].passes ?? null,
        ...(decisionSignal && { decisionSignal }), ...(unpricedOrders.length && { unpricedOrders }) };
    }
    return { windowStartAt: startAt, bookMaxAgeMs: phoenix.freshBookMs, capBps: spec.capBps, at: shared ? phoenix.startedAt + shared.book.offsetMs : null,
      book: shared ? decisionBook(shared.book) : null, sides: [side(left), side(right)] };
  }

  function evaluate(drafts: LabDraft[], commitment: string, lockedAt: number,
    onMatch?: (windowStartedAt: number, reference: string, leg: 'entry' | 'exit', match: SimulatedMatch) => void,
    onDecision?: DecisionObserver, independent = false): LabReport {
    const windows: LabReport['windows'] = [];
    for (let startAt = startedAt + 20_000; startAt + windowMs <= decisionEnd; startAt += windowMs) {
      const observations = windowObservations(drafts, startAt, independent);
      const decisions = drafts.map((draft, index) => decide(draft, index,
        independent ? observations.filter(row => row.signals[index].passes !== undefined) : observations,
        onMatch && ((leg, match) => onMatch(startAt, labVariantRef(draft), leg, match)),
        onDecision && (traces => onDecision(startAt, index, traces)), undefined, independent));
      const shared = independent ? observations.filter(row => row.signals.every(signal => signal.passes !== undefined)).length : observations.length;
      const comparable = shared > 0 && decisions.some(decision => decision.result === 'closed') && decisions.every(decision => decision.result !== 'unscored');
      windows.push({ startAt, comparable, observations: shared, decisions });
    }
    const comparableWindows = windows.filter(window => window.comparable).length;
    const series = drafts.map((draft, index) => {
      let total = 0;
      let peak = 0;
      let drawdown = 0;
      let feesUsd = 0;
      let closed = 0;
      let flat = 0;
      let scored = 0;
      const cumulativeUsd = windows.map(window => {
        const decision = window.decisions[index];
        if (independent ? decision.result !== 'unscored' : window.comparable) {
          scored++;
          total += decision.netPnlUsd ?? 0;
          feesUsd += decision.feesUsd;
          if (decision.result === 'closed') closed++;
          else flat++;
          peak = Math.max(peak, total);
          drawdown = Math.max(drawdown, peak - total);
        }
        return total;
      });
      return { draft, cumulativeUsd, netPnlUsd: scored ? total : null, drawdownUsd: scored ? drawdown : null, feesUsd, closed, flat };
    });
    return { protocol: independent ? 'strategy-lab-replay-v2' : 'strategy-lab-replay-v1', tapeId, commitment, lockedAt, market, startedAt,
      ...(entryCutoffAt !== undefined && { entryCutoffAt }), windowMs, bookMaxAgeMs: 1_000, comparableWindows, context, windows, series };
  }

  function compareExecution(drafts: LabDraft[], slices: number, intervalMs: number) {
    const results: {
      startAt: number;
      variants: ({ signalAt: number; target: bigint; mark?: bigint; immediate: PaperSlice[]; sliced: PaperSlice[]; slicedExit: PaperSlice[] } | undefined)[];
    }[] = [];
    for (let startAt = startedAt + 20_000; startAt + windowMs <= decisionEnd; startAt += windowMs) {
      const observations = windowObservations(drafts, startAt);
      const windowEnd = startAt + windowMs - phoenix.startedAt;
      const lastBook = phoenix.bookAt(windowEnd - 1);
      const mark = lastBook && midpoint(lastBook);
      results.push({ startAt, variants: drafts.map((_, index) => {
        const observed = observations.find(row => row.signals[index].passes);
        if (!observed) return;
        const { book } = observed;
        const mid = midpoint(book);
        const target = mid ? usdToQuoteLots(spec.notionalUsd) * phoenix.scale / mid : 0n;
        const immediate: PaperSlice[] = [];
        phoenix.executeLong(spec, book, (leg, fill) => immediate.push({ leg, filled: fill.filledBaseLots,
          turnover: fill.notionalQuoteLots, fee: fill.feeQuoteLots, blocked: false }), undefined, order => {
          immediate.push({ leg: order.side === 'buy' ? 'entry' : 'exit', filled: 0n, turnover: 0n, fee: 0n, blocked: true });
        });
        const entries = phoenix.sliceLeg(spec, 'buy', book.offsetMs, target, slices, intervalMs, windowEnd, book);
        const exitAt = book.offsetMs + spec.latencyMs + spec.holdMs;
        const exitBook = phoenix.bookAt(exitAt);
        const slicedExits = (entryOrders: PaperSlice[]) => {
          const inventory = entryOrders.reduce((lots, order) => lots + order.filled, 0n);
          return phoenix.sliceLeg(spec, 'sell', exitAt, inventory, slices, intervalMs, windowEnd, exitBook);
        };
        const singleEntry = immediate.filter(order => order.leg === 'entry');
        return { signalAt: phoenix.startedAt + book.offsetMs, target, mark, immediate,
          sliced: [...entries, ...slicedExits(entries)], slicedExit: [...singleEntry, ...slicedExits(singleEntry)] };
      }) });
    }
    return { scale: phoenix.scale, windows: results };
  }
  function features() {
    const books = phoenix.books.slice(-24).map(book => ({ receivedAt: phoenix.startedAt + book.offsetMs,
      midpoint: book.bids[0] && book.asks[0] ? (book.bids[0][0] + book.asks[0][0]) / 2 : null,
      bidDepth: book.bids.slice(0, 5).reduce((sum, [, size]) => sum + size, 0),
      askDepth: book.asks.slice(0, 5).reduce((sum, [, size]) => sum + size, 0),
    }));
    return { market, tapeId, from: startedAt, to: endedAt, books, flow: flowAt(endedAt, 20_000), context,
      marketStatsFrames: basis?.frames ?? 0 };
  }
  function inspectMetrics(queries: LabMetricQuery[]) {
    const eligible = phoenix.books.filter(book => phoenix.startedAt + book.offsetMs >= startedAt + 20_000 &&
      phoenix.startedAt + book.offsetMs <= decisionEnd);
    const stride = Math.max(1, Math.ceil(eligible.length / 128));
    const sample = eligible.filter((_book, index) => index % stride === 0);
    return { market, tapeId, notionalUsd: spec.notionalUsd, capBps: spec.capBps, from: startedAt, to: endedAt,
      sampledObservations: sample.length, metrics: queries.map(query => {
        const values = sample.map(book => metricValue(book, query)).filter((value): value is number =>
          value !== undefined && Number.isFinite(value)).sort((left, right) => left - right);
        const percentile = (p: number) => values.length ? values[Math.floor((values.length - 1) * p)] : null;
        return { ...query, usableObservations: values.length, p10: percentile(0.1), median: percentile(0.5), p90: percentile(0.9) };
      }) };
  }

  function traceWindow(draft: LabDraft, startAt: number) {
    const graph = graphFor(draft);
    if (!packets || !graph) throw new Error('A recorded momentum rule and a trace-enabled tape are required.');
    const output = graph.definition.outputs[0];
    const gates = [output.base, ...output.conditions].map(id => {
      const gate = graph.definition.nodes.find(node => node.id === id);
      if (gate?.op !== 'threshold') throw new Error('Missing frozen signal gate.');
      return gate;
    });
    const rules = gates.map((gate, index) => {
      const query = draft.conditions?.[index - 1];
      const metric = labMetrics[query?.metric ?? 'mid_return_bps'];
      const lookback = query?.lookbackMs ?? metric.defaultLookbackMs;
      return { name: metric.name + (lookback ? ' (' + lookback / 1000 + 's)' : ''), unit: metric.unit, operator: gate.operator, threshold: gate.threshold };
    });
    const frames: SignalTrace['frames'] = [];
    const books: SignalTrace['books'] = {};
    const bySequence = new Map(phoenix.books.map((book, index) => [book.sequence, index]));
    let book: Book | undefined;
    const empty = gates.map(() => null);
    let values: (number | null)[] = empty;
    for (const event of packets) {
      const index = event.bookSequence === undefined ? undefined : bySequence.get(event.bookSequence);
      const update = index === undefined ? undefined : phoenix.books[index];
      const evalAt = update && phoenix.startedAt + update.offsetMs;
      const clock = evalAt ?? event.receivedAt;
      if (clock >= startAt + windowMs) continue;
      let sampledAt: number | null = null;
      let passed: boolean | null = null;
      const before = values;
      if (update && index !== undefined && evalAt !== undefined) {
        book = update;
        if (evalAt >= startedAt + 20_000 && evalAt <= decisionEnd && evalAt < (entryCutoffAt ?? Infinity) &&
            phoenix.books[index + 1]?.offsetMs !== update.offsetMs) {
          sampledAt = evalAt;
          const result = graph.executor.evaluate(update, ago => phoenix.bookAt(update.offsetMs - ago), query => metricValue(update, query));
          values = gates.map(gate => result.values[gate.input] as number | null);
          passed = result.outputs[0].passes;
        }
      } else if (event.kind === 'book / gap' || event.kind === 'book / end') {
        book = undefined;
        values = empty;
      }
      if (clock < startAt) continue;
      if (book && !books[book.sequence]) books[book.sequence] = decisionBook(book);
      frames.push({ sequence: event.sequence, receivedAt: event.receivedAt, kind: event.kind, bookSequence: book?.sequence ?? null,
        sampledAt, before, after: values, passed, action: null, intent: null });
    }
    return { graphHash: graph.executor.hash, rules, frames, books };
  }

  function continuous(drafts: LabDraft[], selected: string, independent = false) {
    const firstAt = startedAt + 20_000;
    const entryTimes: number[] = [];
    const observations = new Map<number, { coveredObservations: number; unavailableObservations?: number; ruleSkips: number; blockedCondition?: LabDecision['conditionEvidence'] }>();
    const rules = independent ? drafts.filter(draft => labVariantRef(draft) === selected) : drafts;
    for (const [index, book] of phoenix.books.entries()) {
      const at = phoenix.startedAt + book.offsetMs;
      if (at < firstAt || at > decisionEnd || (entryCutoffAt !== undefined && at >= entryCutoffAt) ||
          phoenix.books[index + 1]?.offsetMs === book.offsetMs) continue;
      const signals = rules.map(draft => ({ reference: labVariantRef(draft), ...entryStrategy.decide(book, draft) }));
      const available = signals.every(signal => signal.passes !== undefined);
      if (!available && !independent) continue;
      const active = signals.find(signal => signal.reference === selected);
      const startAt = firstAt + Math.floor((at - firstAt) / windowMs) * windowMs;
      const window = observations.get(startAt) ?? { coveredObservations: 0, ruleSkips: 0 };
      if (available) window.coveredObservations++;
      else window.unavailableObservations = (window.unavailableObservations ?? 0) + 1;
      if (active?.passes) entryTimes.push(at);
      if (active?.blocked) {
        window.ruleSkips++;
        window.blockedCondition ??= active.evidence;
      }
      observations.set(startAt, window);
    }
    function priceOrder({ leg, decisionAt, reduceBaseLots }: DirectionalProposal) {
      const book = phoenix.bookAt(decisionAt - phoenix.startedAt);
      const mid = book && midpoint(book);
      if (!book || !mid) return;
      const quantity = reduceBaseLots ?? usdToQuoteLots(spec.notionalUsd) * phoenix.scale / mid;
      return phoenix.directionalTerms(spec, leg === 'entry' ? 'buy' : 'sell', book, quantity);
    }
    const matchOrder = (side: 'buy' | 'sell', decisionAt: number, quantity?: bigint, onUnpriced?: UnpricedObserver) => {
      const offset = decisionAt - phoenix.startedAt;
      const coverage = phoenix.bookCoverage(offset);
      const book = coverage.reason ? undefined : coverage.book;
      const mid = book && midpoint(book);
      if (!book || !mid) {
        if (quantity !== undefined) onUnpriced?.(phoenix.unpricedOrder(side, 'pricing', offset, quantity, null, coverage));
        return;
      }
      if (entryCutoffAt === undefined && decisionAt + spec.latencyMs > endedAt) return;
      const requested = quantity ?? usdToQuoteLots(spec.notionalUsd) * phoenix.scale / mid;
      if (requested === 0n) return;
      let output: SimulatedMatch | undefined;
      phoenix.match(spec, side, book, offset, requested, (_leg, matched) => { output = matched; }, undefined, onUnpriced);
      return output;
    };
    return { firstAt, endedAt, entryCutoffAt, windowMs, entryTimes, observations, priceOrder, matchOrder };
  }
  return { tapeId, rules: phoenix.rules, endedAt, captureStartedAt: Math.min(fills.startAt, phoenix.startedAt, basis?.startedAt ?? Infinity),
    evaluate, compareWindow, compareExecution, features, inspectMetrics, continuous, traceWindow };
}

export type ContinuousMarketReplay = ReturnType<Awaited<ReturnType<typeof loadStrategyLab>>['continuous']>;
