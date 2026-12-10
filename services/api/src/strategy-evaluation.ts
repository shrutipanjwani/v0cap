import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { feeRateToMicro, usdToQuoteLots } from '@ellipsis-labs/rise';
import type { CrossVenuePerpContext, ForwardTrialReport, PerpForwardReport, PerpStrategySpec, SpotFlowEvidence, StrategyFill, StrategyReplayReport, StrategyRun, StrategySpec } from '@market-reps/arena-contract';
import type { LabDecision, LabDraft, LabReport } from '@market-reps/arena-contract';
import { readBookTape } from './book-tape.ts';
import type { TapeEvent, TapeHeader } from './book-tape.ts';
import { cappedPrice, fillDisplayedDepth, midpoint, quoteUsd, visibleDepth } from './displayed-fill.ts';
import { maxReplayNotionalUsd, readRecordedReplayRules } from './fill-replay.ts';
import { createForwardLock, createPerpForwardLock } from './forward-protocol.ts';
import { loadForwardSpot } from './forward-spot-evidence.ts';
import { perpFlowGate } from './perp-cohort.ts';
import { loadPhoenixFlow } from './phoenix-flow.ts';
import { loadPhoenixLiveFills } from './phoenix-live-fills.ts';
import { spotPools } from './spot-trades.ts';
import type { SpotPoll, SpotTapeEnd, SpotTapeHeader } from './spot-trades.ts';

type Book = Extract<TapeEvent, { kind: 'book' }>;
type TrialSpot = Extract<SpotPoll, { status: 'ok' }>;
type CommonSpec = Omit<StrategySpec, 'minPoolUsd'>;
type Gate = { result: 'waiting' | 'filtered'; reason: string };
type Challenger<Opportunity> = {
  variant: Exclude<StrategyRun['variant'], 'momentum'>;
  protocol: string;
  assess: (at: number, momentumBps: number) => { opportunity: Opportunity; gate?: Gate };
};

const bounded = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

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

async function createTrialEvaluator(folder: string, externalRaw: string) {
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
  const rules = await readRecordedReplayRules();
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

  function match(spec: CommonSpec, side: 'buy' | 'sell', decision: Book, decisionOffset: number, quantity: bigint) {
    const mid = midpoint(decision);
    const arrivalOffset = decisionOffset + spec.latencyMs;
    const book = spec.latencyMs === 0 ? decision : bookAt(arrivalOffset);
    if (!book || mid === undefined) return;
    const cap = cappedPrice(mid, spec.capBps, tick, side);
    const depth = visibleDepth(side === 'buy' ? book.asks : book.bids, cap, tick, side, rules);
    const fill = fillDisplayedDepth(depth, quantity, scale, feeRate);
    const summary: StrategyFill = {
      decisionAt: startedAt + decisionOffset, arrivalAt: startedAt + arrivalOffset, slot: book.slot, bookAgeMs: arrivalOffset - book.offsetMs,
      requestedSol: Number(quantity) / Number(scale), filledSol: Number(fill.filled) / Number(scale),
      notionalUsd: quoteUsd(fill.turnover), feeUsd: quoteUsd(fill.fee), limitUsd: quoteUsd(cap),
    };
    return { ...fill, summary };
  }

  function executeLong(spec: CommonSpec, qualifyingBook: Book): Omit<StrategyRun, 'variant' | 'commitment'> {
    const initial = { entry: null, exit: null, positionSol: 0, netPnlUsd: null };
    const mid = midpoint(qualifyingBook);
    if (!mid) return { ...initial, result: 'incomplete', reason: 'The entry benchmark is unavailable.' };
    const quantity = usdToQuoteLots(spec.notionalUsd) * scale / mid;
    if (quantity === 0n) return { ...initial, result: 'unfilled', reason: 'The target size is below one Phoenix lot.' };
    const entry = match(spec, 'buy', qualifyingBook, qualifyingBook.offsetMs, quantity);
    if (!entry) return { ...initial, result: 'incomplete', reason: 'The entry arrived without a fresh Phoenix book.' };
    if (entry.filled === 0n) return { ...initial, result: 'unfilled', entry: entry.summary, reason: 'The entry found no liquidity inside its price cap.' };
    const exitAt = qualifyingBook.offsetMs + spec.latencyMs + spec.holdMs;
    const exitBook = bookAt(exitAt);
    const exit = exitBook && match(spec, 'sell', exitBook, exitAt, entry.filled);
    const positionSol = Number(entry.filled - (exit?.filled ?? 0n)) / Number(scale);
    const ledger = { ...initial, entry: entry.summary, exit: exit?.summary ?? null, positionSol };
    if (!exit || positionSol > 0) return { ...ledger, result: 'incomplete', reason: exit ? 'The exit left residual exposure at the price cap.' : 'The exit lacked a fresh Phoenix book.' };
    return { ...ledger, result: 'closed', reason: 'The paper position closed under the agreed exit rule.', netPnlUsd: quoteUsd(exit.turnover - entry.turnover - entry.fee - exit.fee) };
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
  return { startedAt, endOffset, bookCount: books.length, coverage, evidenceSha256: hash.digest('hex'), evaluateWindow, books, bookAt, executeLong };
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

async function loadPerpSources(folder: string) {
  const [fills, contextRaw, live] = await Promise.all([
    loadPhoenixFlow(join(folder, 'phoenix-fills.ndjson')), readFile(join(folder, 'perp-context.json'), 'utf8'),
    loadPhoenixLiveFills(join(folder, 'phoenix-live-fills.ndjson')),
  ]);
  const phoenix = await createTrialEvaluator(folder, JSON.stringify(live ? [fills.raw, contextRaw, live.raw] : [fills.raw, contextRaw]));
  const flowAt = (at: number, windowMs: number) => {
    const primary = fills.flowAt(at, windowMs);
    return primary.status === 'usable' ? primary : live?.flowAt(at, windowMs) ?? primary;
  };
  return { fills, contextRaw, phoenix, flowAt };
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

export async function loadStrategyLab(folder: string, spec: PerpStrategySpec) {
  const { fills, contextRaw, phoenix, flowAt } = await loadPerpSources(folder);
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

  function entrySignal(draft: LabDraft, book: Book): boolean | undefined {
    const current = observedMid(book);
    if (!current) return;
    const offset = book.offsetMs;
    if (draft.kind === 'flow' || draft.kind === 'momentum-flow') {
      const flow = flowAt(phoenix.startedAt + offset, 20_000);
      if (flow.status !== 'usable') return;
      const buys = (flow.volumeUsd ?? 0) >= 1_000 && (flow.buyShare ?? 0) * 100 >= draft.threshold;
      if (draft.kind === 'flow') return buys;
      const before = observedMid(phoenix.bookAt(offset - 4_000));
      return before ? buys && bps(current, before) >= 2 : undefined;
    }
    if (draft.kind === 'imbalance') {
      const bid = book.bids[0]?.[0];
      const ask = book.asks[0]?.[0];
      if (!bid || !ask) return;
      const bidDepth = book.bids.slice(0, 5).reduce((sum, [, size]) => sum + size, 0);
      const askDepth = book.asks.slice(0, 5).reduce((sum, [, size]) => sum + size, 0);
      if (!bidDepth || !askDepth) return;
      return bidDepth / (bidDepth + askDepth) * 100 >= draft.threshold && bps(ask, bid) <= 8;
    }
    if (draft.kind === 'breakout') {
      const initial = observedMid(phoenix.bookAt(offset - 8_000));
      if (!initial) return;
      const previous = phoenix.books.filter(item => item.offsetMs >= offset - 8_000 && item.offsetMs < offset);
      if ([2_000, 4_000, 6_000].some(ago => observedMid(phoenix.bookAt(offset - ago)) === undefined)) return;
      const high = previous.reduce((max, item) => Math.max(max, observedMid(item) ?? 0), initial);
      return bps(current, high) >= draft.threshold;
    }
    if (draft.kind === 'rebound') {
      const before = observedMid(phoenix.bookAt(offset - 5_000));
      const trough = observedMid(phoenix.bookAt(offset - 1_000));
      if (!before || !trough) return;
      return bps(trough, before) <= -draft.threshold && bps(current, trough) >= 0.5;
    }
    const before = observedMid(phoenix.bookAt(offset - 4_000));
    return before ? bps(current, before) >= draft.threshold : undefined;
  }

  function decide(draft: LabDraft, index: number, observations: { book: Book; signals: (boolean | undefined)[] }[]): LabDecision {
    for (const { book, signals } of observations) {
      if (!signals[index]) continue;
      const result = phoenix.executeLong(spec, book);
      return { kind: draft.kind, result: result.result === 'closed' ? 'closed' : 'unscored', reason: result.reason,
        netPnlUsd: result.netPnlUsd, feesUsd: (result.entry?.feeUsd ?? 0) + (result.exit?.feeUsd ?? 0), entry: result.entry, exit: result.exit,
        remainingExposureSol: result.positionSol };
    }
    return { kind: draft.kind, result: observations.length ? 'flat' : 'unscored', reason: observations.length
      ? `No entry on ${observations.length} shared observations.` : 'No observation met the coverage requirements for every selected rule.',
      netPnlUsd: null, feesUsd: 0, entry: null, exit: null };
  }

  function evaluate(drafts: LabDraft[], commitment: string, lockedAt: number): LabReport {
    const windows: LabReport['windows'] = [];
    for (let startAt = startedAt + 20_000; startAt + windowMs <= endedAt; startAt += windowMs) {
      const endAt = startAt + windowMs - spec.holdMs - 2 * spec.latencyMs;
      const books = phoenix.books.filter(book => phoenix.startedAt + book.offsetMs >= startAt && phoenix.startedAt + book.offsetMs < endAt);
      const observations = books.map(book => ({ book, signals: drafts.map(draft => entrySignal(draft, book)) }))
        .filter(row => row.signals.every(signal => signal !== undefined));
      const decisions = drafts.map((draft, index) => decide(draft, index, observations));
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
    return { market: 'SOL-PERP', tapeId, from: startedAt, to: endedAt, books, flow: flowAt(endedAt, 20_000), context };
  }
  return { tapeId, evaluate, features };
}
