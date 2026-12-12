import { feeRateToMicro, usdToQuoteLots } from '@ellipsis-labs/rise';
import type { ThesisTrial } from '@market-reps/arena-contract';
import { labVariantRef } from '@market-reps/arena-contract';
import { createOrderedLoop, document, ndjson, sha256, startDirectionalLoop } from '@market-reps/execution';
import type { DirectionalEvent, DirectionalIntent, DirectionalLeg, DirectionalProposal, OrderJournal } from '@market-reps/execution';
import { bidDepthSharePct, cappedPrice, fillDisplayedDepth, midpoint, midpointReturnBps, parseBookSnapshot, visibleDepth } from '@market-reps/execution/phoenix';
import type { BookSnapshot } from '@market-reps/execution/phoenix/tape';
import { hasVerifiedForwardLock } from './capital-readiness.ts';
import { createPerpForwardLock, exitTailMs } from './forward-protocol.ts';

export const directionalPaperProtocol = 'v0cap-phoenix-directional-paper-v1';
export type DirectionalShadowInput = { kind: 'book'; book: BookSnapshot } | { kind: 'book-gap' | 'timer' | 'end' } |
  { kind: 'funding'; effectiveAt: number; rateQuoteLotsPerBaseLot: string } | { kind: 'funding-gap'; reason: string };
type Source = Pick<ThesisTrial, 'id' | 'lockedAt' | 'endsAt' | 'variants' | 'execution' | 'exitCoverage' | 'commitment' | 'status'>;
type ShadowFill = { filled: bigint; turnover: bigint; fee: bigint; reason?: string; slot?: number; bookAgeMs?: number };

export function lockDirectionalShadow(source: Source, startedAt: number, durationMs: number) {
  const { id, lockedAt, endsAt, variants, execution, exitCoverage, commitment, status } = source;
  const frozen = { id, lockedAt, endsAt, variants, execution, exitCoverage, commitment, status };
  if (status !== 'complete' || !hasVerifiedForwardLock(frozen) || !execution?.marketRules || !execution.market ||
      !Number.isSafeInteger(startedAt) || startedAt < lockedAt || !Number.isSafeInteger(durationMs) || durationMs < 60_000 || durationMs > 900_000 ||
      variants.length < 1 || variants.some(({ draft }) => draft.kind !== 'momentum' || draft.conditions?.some(rule => rule.metric !== 'bid_depth_share_pct'))) {
    throw new Error('Use a frozen Phoenix momentum or momentum with bid-depth lock and a 60–900 second paper capture.');
  }
  const cutoffAt = startedAt + durationMs;
  return { protocol: directionalPaperProtocol, sourceJson: JSON.stringify(frozen), startedAt, cutoffAt, throughAt: cutoffAt + exitTailMs(execution) } as const;
}

export type DirectionalShadowLock = ReturnType<typeof lockDirectionalShadow>;

export function startDirectionalShadow(lock: DirectionalShadowLock, journalFor?: (reference: string) => OrderJournal) {
  const source = JSON.parse(lock.sourceJson) as Source;
  if (document(lock) !== document(lockDirectionalShadow(source, lock.startedAt, lock.cutoffAt - lock.startedAt))) {
    throw new Error('The directional shadow lock changed.');
  }
  const execution = source.execution!;
  const rules = execution.marketRules!;
  const windowMs = createPerpForwardLock(execution, lock.startedAt).windowMs;
  const firstSignalAt = lock.startedAt + 20_000;
  const scale = 10n ** BigInt(rules.baseLotsDecimals);
  const tick = BigInt(rules.tickSize) * scale;
  const feeRate = BigInt(feeRateToMicro(rules.takerFee));
  const frames: { at: number; book?: BookSnapshot }[] = [];
  const decisions: { at: number; windowAt: number; reference: string; momentumBps: number; bidDepthSharePct?: number; action: string }[] = [];
  const intents: (DirectionalIntent & { reference: string })[] = [];
  const accounts: (Extract<DirectionalEvent, { kind: 'account' }> & { reference: string; at: number; leg: DirectionalLeg;
    positionBaseLots: string; quoteLots: string; feeQuoteLots: string; reason?: string; slot?: number; bookAgeMs?: number })[] = [];
  const funding: { reference: string; effectiveAt: number; receivedAt: number; rateQuoteLotsPerBaseLot: string;
    positionBaseLots: string; paymentQuoteLots: string }[] = [];
  let books = 0;
  let timers = 0;
  let fundingGaps = 0;
  let endingAt: number | undefined;

  function freshBook(at: number) {
    let low = 0;
    let high = frames.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (frames[middle].at <= at) low = middle + 1;
      else high = middle;
    }
    const frame = frames[low - 1];
    return frame?.book && at - frame.at <= execution.bookMaxAgeMs ? frame : undefined;
  }

  function price({ leg, decisionAt, reduceBaseLots }: DirectionalProposal) {
    const frame = freshBook(decisionAt);
    const mid = frame?.book && midpoint(frame.book);
    if (!mid) return;
    const quantity = reduceBaseLots ?? usdToQuoteLots(execution.notionalUsd) * scale / mid;
    if (quantity <= 0n) return;
    return { requestedBaseLots: String(quantity), limitPriceQuoteLotsPerUnit: String(cappedPrice(mid, execution.capBps, tick, leg === 'entry' ? 'buy' : 'sell')) };
  }

  function match(intent: DirectionalIntent): ShadowFill {
    const frame = freshBook(intent.arrivalAt);
    const book = frame?.book;
    if (!book || !intent.terms) return { filled: 0n, turnover: 0n, fee: 0n, reason: !intent.terms ? 'no-price-at-decision' : 'no-fresh-book-at-arrival' };
    const side = intent.leg === 'entry' ? 'buy' : 'sell';
    const levels = side === 'buy' ? book.asks : book.bids;
    const depth = visibleDepth(levels, BigInt(intent.terms.limitPriceQuoteLotsPerUnit), tick, side, rules);
    const result = fillDisplayedDepth(depth, BigInt(intent.terms.requestedBaseLots), scale, feeRate);
    return { ...result, slot: book.slot, bookAgeMs: intent.arrivalAt - frame.at,
      ...(result.remaining > 0n && { reason: result.filled ? 'insufficient-depth' : 'no-liquidity-within-cap' }) };
  }

  const variants = source.variants.map(variant => ({ reference: labVariantRef(variant.draft), draft: variant.draft,
    engine: startDirectionalLoop(lock.startedAt, { ...execution, entryCutoffAt: lock.cutoffAt }, price, journalFor?.(labVariantRef(variant.draft))) }));

  function dispatch(variant: typeof variants[number], event: DirectionalEvent, at: number) {
    const packet = variant.engine.next(event, at);
    const result = variant.engine.ingest(packet);
    if (result.kind === 'intent') intents.push({ reference: variant.reference, ...result.intent });
    return result;
  }

  function advance(until: number, inclusive: boolean) {
    for (;;) {
      const at = Math.min(...variants.map(({ engine }) => Math.min(engine.nextArrivalAt, engine.exitDueAt)));
      if (at > until || at === until && !inclusive) break;
      for (const variant of variants) {
        if (variant.engine.nextArrivalAt === at) {
          const arrival = dispatch(variant, { kind: 'timer', action: 'arrival' }, at);
          if (arrival.kind !== 'arrival') throw new Error('Directional timer did not release its order.');
          const { intent } = arrival;
          const fill = match(intent);
          const event = { kind: 'account' as const, orderId: intent.orderId, filledBaseLots: String(fill.filled) };
          const account = dispatch(variant, event, at);
          if (account.kind !== 'account') throw new Error('Directional fill did not reach the paper account.');
          accounts.push({ reference: variant.reference, at, ...event, leg: intent.leg,
            positionBaseLots: String(account.after), quoteLots: String(fill.turnover), feeQuoteLots: String(fill.fee),
            reason: fill.reason, slot: fill.slot, bookAgeMs: fill.bookAgeMs });
        }
        if (variant.engine.exitDueAt === at) dispatch(variant, { kind: 'timer', action: 'exit' }, at);
      }
    }
  }

  const loop = createOrderedLoop<DirectionalShadowInput, void>(lock.startedAt, ({ event, receivedAt: at }) => {
    if (endingAt !== undefined) throw new Error('Unexpected input after the directional tape ended.');
    advance(at, false);
    if (event.kind === 'book') {
      const book = parseBookSnapshot(event.book);
      if (!book) throw new Error('Malformed Phoenix directional book.');
      frames.push({ at, book });
      books++;
    } else if (event.kind === 'book-gap') frames.push({ at });
    else if (event.kind === 'timer') timers++;
    else if (event.kind === 'funding-gap') fundingGaps++;
    else if (event.kind === 'funding') {
      const { effectiveAt, rateQuoteLotsPerBaseLot } = event;
      for (const variant of variants) {
        const result = dispatch(variant, event, at);
        if (result.kind !== 'funding') throw new Error('Directional funding was not applied.');
        funding.push({ reference: variant.reference, effectiveAt, receivedAt: at, rateQuoteLotsPerBaseLot,
          positionBaseLots: String(result.position), paymentQuoteLots: String(result.payment) });
      }
    } else if (event.kind === 'end') endingAt = at;
    else throw new Error('Unknown directional tape event.');
    advance(at, true);
    if (event.kind !== 'book' || at < firstSignalAt || at >= lock.cutoffAt) return;
    const before = freshBook(at - 4_000)?.book;
    const momentum = midpointReturnBps(event.book, before);
    const bidDepth = bidDepthSharePct(event.book);
    if (momentum === undefined || bidDepth === undefined && variants.some(variant => variant.draft.conditions?.length)) return;
    const windowAt = firstSignalAt + Math.floor((at - firstSignalAt) / windowMs) * windowMs;
    for (const variant of variants) {
      const basePass = momentum >= variant.draft.threshold;
      const depthPass = variant.draft.conditions?.every(rule => rule.operator === 'gte' ? bidDepth! >= rule.threshold : bidDepth! <= rule.threshold) ?? true;
      const result = basePass && depthPass ? dispatch(variant, { kind: 'market', windowAt }, at) : undefined;
      decisions.push({ at, windowAt, reference: variant.reference, momentumBps: momentum, bidDepthSharePct: bidDepth,
        action: !basePass ? 'below-momentum' : !depthPass ? 'rule-skip' : result?.kind === 'skip' ? result.reason : 'submit-entry' });
    }
    advance(at, true);
  });

  function finish(inputSha256: string) {
    if (endingAt === undefined || endingAt < lock.throughAt || !books || !timers || variants.some(({ engine }) =>
      Number.isFinite(engine.nextArrivalAt) || Number.isFinite(engine.exitDueAt))) throw new Error('Directional tape ended before the locked paper run finished.');
    const files = { 'decisions.ndjson': ndjson(decisions), 'order-intents.ndjson': ndjson(intents), 'account-events.ndjson': ndjson(accounts), 'funding.ndjson': ndjson(funding) };
    const receipt = { mode: 'paper', protocol: directionalPaperProtocol, market: execution.market, sourceCommitment: source.commitment,
      lockSha256: sha256(document(lock)), inputSha256, decisions: decisions.length, intents: intents.length, accountEvents: accounts.length,
      decisionSha256: sha256(files['decisions.ndjson']), intentSha256: sha256(files['order-intents.ndjson']),
      accountSha256: sha256(files['account-events.ndjson']), fundingSha256: sha256(files['funding.ndjson']),
      books, timers, fundingRows: funding.length, fundingGaps, variants: variants.map(({ reference, engine }) => ({ reference, endingBaseLots: String(engine.position) })) };
    return { ...files, 'receipt.json': document(receipt) };
  }
  return { ...loop, finish, inspect: () => ({ books, timers, intents: intents.length, lastBookAt: frames[frames.length - 1]?.at ?? null,
    variants: variants.map(({ reference, engine }) => ({ reference, positionBaseLots: String(engine.position),
      nextExitAt: Number.isFinite(engine.exitDueAt) ? engine.exitDueAt : null, openOrder: engine.pendingIntent ?? null })) }) };
}
