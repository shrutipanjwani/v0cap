import type { PacketUpdate } from '@market-reps/arena-contract';
import { phoenixLiveFlowAt } from '@market-reps/execution/phoenix/tape';
import type { PhoenixLiveFillFrame } from '@market-reps/execution/phoenix/tape';
import { basisAt } from './phoenix-basis.ts';
import type { PhoenixBasisFrame } from './phoenix-basis.ts';
import { feeRateToMicro, usdToQuoteLots } from '@ellipsis-labs/rise';
import type { CrossVenuePerpContext, ThesisTrial } from '@market-reps/arena-contract';
import { labVariantRef } from '@market-reps/arena-contract';
import { createOrderedLoop, document, ndjson, sha256, startDirectionalLoop } from '@market-reps/execution';
import type { DirectionalEvent, DirectionalIntent, DirectionalLeg, DirectionalProposal, OrderedCursor, OrderJournal } from '@market-reps/execution';
import { breakoutGraphVersion, contractPriceDispersion, entryDepthPercent, phoenixMetric, bidDepthNodeId, cappedPrice, compilePhoenixSignalGraph, fillDisplayedDepth, midpoint, midpointNodeId, priorWindowBooks, parseBookSnapshot, visibleDepth } from '@market-reps/execution/phoenix';
import type { PhoenixSignalGraph } from '@market-reps/execution/phoenix';
import type { BookSnapshot } from '@market-reps/execution/phoenix/tape';
import { hasVerifiedForwardLock } from './capital-readiness.ts';
import { createPerpForwardLock, exitTailMs } from './forward-protocol.ts';
import { buildPhoenixStrategyGraph } from '@market-reps/execution/phoenix';

const legacyProtocol = 'v0cap-phoenix-directional-paper-v1';
const graphProtocol = 'v0cap-phoenix-directional-paper-v2';
export const residualExitPolicy = 'fresh-book-residual-exit-v1';
export type DirectionalShadowInput = { kind: 'book'; book: BookSnapshot; observedAt?: number } | { kind: 'book-gap' | 'timer' | 'end' } |
  { kind: 'exit-policy'; policy: typeof residualExitPolicy } |
  { kind: 'perp-flow'; frame: PhoenixLiveFillFrame } | { kind: 'perp-basis'; frame: PhoenixBasisFrame } |
  { kind: 'cross-venue-context'; market: string; context: CrossVenuePerpContext } |
  { kind: 'funding'; effectiveAt: number; rateQuoteLotsPerBaseLot: string; hourlyRatePercent?: string } | { kind: 'funding-gap'; reason: string };
export type WindowAlignment = {
  experiment_id: string; cohort_start_slot: number; coingecko_snapshot_id: string | null;
  window_at: number; decision_at: number; slot: number;
};
export type PairWindow = WindowAlignment & {
  book: BookSnapshot; received_at: number; snapshot_age_ms: number | null;
  snapshot_usable: boolean; actions: ('enter' | 'exit' | 'hold')[];
};
type Source = { initialContext?: CrossVenuePerpContext } & Pick<ThesisTrial, 'id' | 'lockedAt' | 'endsAt' | 'variants' | 'execution' | 'exitCoverage' | 'commitment' | 'status'>;
type ShadowFill = { filled: bigint; turnover: bigint; fee: bigint; reason?: string; slot?: number; bookAgeMs?: number };
export type RecordedSettlement = Pick<ShadowFill, 'filled' | 'turnover' | 'fee'>;
type ResolveSettlement = (reference: string, intent: DirectionalIntent, at: number) => RecordedSettlement;
type RunClock = { sourceJson: string; startedAt: number; cutoffAt: number; throughAt: number };
export type DirectionalShadowLock = RunClock & ({ protocol: typeof legacyProtocol } |
  { protocol: typeof graphProtocol; signalGraph: PhoenixSignalGraph; signalGraphSha256: string });

function directionalLock(source: Source, startedAt: number, durationMs: number, protocol: DirectionalShadowLock['protocol']): DirectionalShadowLock {
  const { id, lockedAt, endsAt, variants, execution, exitCoverage, commitment, status } = source;
  const frozen = { id, lockedAt, endsAt, variants, execution, exitCoverage, commitment, status };
  const freshLock = protocol === graphProtocol && status === 'recording' && startedAt === lockedAt && startedAt + durationMs === endsAt;
  if ((status !== 'complete' && !freshLock) || !hasVerifiedForwardLock(frozen) || !execution?.marketRules || !execution.market ||
      !Number.isSafeInteger(startedAt) || startedAt < lockedAt || !Number.isSafeInteger(durationMs) || durationMs < 60_000 || durationMs > 900_000 ||
      (protocol !== legacyProtocol && protocol !== graphProtocol)) {
    throw new Error('Use a frozen Phoenix strategy lock and a 60–900 second paper capture.');
  }
  const signalGraph = buildPhoenixStrategyGraph(variants.map(variant => variant.draft));
  if (!signalGraph) throw new Error('Select a frozen strategy graph for directional paper capture.');
  const cutoffAt = startedAt + durationMs;
  const clock = { sourceJson: JSON.stringify(frozen), startedAt, cutoffAt, throughAt: cutoffAt + exitTailMs(execution) };
  return protocol === legacyProtocol ? { protocol, ...clock } :
    { protocol, ...clock, signalGraph, signalGraphSha256: compilePhoenixSignalGraph(signalGraph).hash };
}

export function lockDirectionalShadow(source: Source, startedAt: number, durationMs: number) {
  return directionalLock(source, startedAt, durationMs, graphProtocol);
}

export function continuousLock(source: {initialContext?: CrossVenuePerpContext} & Pick<ThesisTrial, 'id' | 'lockedAt' | 'execution' | 'variants'>) {
  if (!source.execution?.marketRules || source.execution.bookMaxAgeMs !== 1000 || !source.variants.length)
    throw new Error('Continuous paper needs frozen market rules and a one-second book cutoff.');
  const minuteWindow = source.variants.some(v => v.draft.lookbackMs === 900_000);
  if (minuteWindow && (source.execution.market !== 'SOL-PERP' || !source.variants.every(v => v.draft.lookbackMs === 900_000)))
    throw Error('Use SOL-PERP and compare strategies with the same minute decision window.');
  const signalGraph = buildPhoenixStrategyGraph(source.variants.map(v => v.draft))!;
  return { protocol: 'v0cap-continuous-paper-v1' as const, sourceJson: JSON.stringify(source), startedAt: source.lockedAt,
    signalGraph, signalGraphSha256: compilePhoenixSignalGraph(signalGraph).hash };
}

type ShadowCheckpoint = {
  minuteBars?: {firstSlot: number | null; snapshotId: string | null; bars: {at:number;high:number}[]; current?: {at:number;high:number}};
  cursor: OrderedCursor;
  books: number; timers: number; fundingGaps: number; endingAt?: number; retryResidualExits: boolean;
  frames: { at: number; book?: BookSnapshot }[]; flowFrames: PhoenixLiveFillFrame[]; basisFrames: PhoenixBasisFrame[];
  context?: CrossVenuePerpContext; variants: ReturnType<ReturnType<typeof startDirectionalLoop>['checkpoint']>[];
};

export function startDirectionalShadow(lock: DirectionalShadowLock | ReturnType<typeof continuousLock>, journalFor?: (reference: string) => OrderJournal, saved?: ShadowCheckpoint, resolveSettlement?: ResolveSettlement) {
  const source = JSON.parse(lock.sourceJson) as Source;
  const continuous = lock.protocol === 'v0cap-continuous-paper-v1';
  const cutoffAt = continuous ? Infinity : lock.cutoffAt;
  if (document(lock) !== document(continuous ? continuousLock(source) : directionalLock(source, lock.startedAt, cutoffAt - lock.startedAt, lock.protocol))) {
    throw new Error('The directional shadow lock changed.');
  }
  const graphSpec = lock.protocol !== legacyProtocol ? lock.signalGraph : buildPhoenixStrategyGraph(source.variants.map(variant => variant.draft))!;
  const graph = compilePhoenixSignalGraph(graphSpec);
  const execution = source.execution!;
  const rules = execution.marketRules!;
  const windowMs = createPerpForwardLock(execution, lock.startedAt).windowMs;
  const minuteWindow = graphSpec.version === breakoutGraphVersion;
  const minuteBars: NonNullable<ShadowCheckpoint['minuteBars']> = saved?.minuteBars ?? {firstSlot:null, snapshotId:null, bars:[]};
  const windows: PairWindow[] = [];
  const firstSignalAt = lock.startedAt + 20_000;
  const scale = 10n ** BigInt(rules.baseLotsDecimals);
  const tick = BigInt(rules.tickSize) * scale;
  const feeRate = BigInt(feeRateToMicro(rules.takerFee));
  const frames: ShadowCheckpoint['frames'] = saved?.frames ?? [];
  const decisions: { at: number; windowAt: number; reference: string; momentumBps?: number; bidDepthSharePct?: number; dispersionBps?: number; alignment?: WindowAlignment; action: string }[] = [];
  let updates:PacketUpdate[]=[];
  let packetValues: ReturnType<typeof graph.evaluate>['values'] | undefined;
  const signals: ({ at: number; slot: number } & ReturnType<typeof graph.evaluate>)[] = [];
  const intents: (DirectionalIntent & { reference: string })[] = [];
  const accounts: (Extract<DirectionalEvent, { kind: 'account' }> & { reference: string; at: number; leg: DirectionalLeg; side?:'buy'|'sell';
    positionBaseLots: string; quoteLots: string; feeQuoteLots: string; reason?: string; slot?: number; bookAgeMs?: number })[] = [];
  const funding: { reference: string; effectiveAt: number; receivedAt: number; rateQuoteLotsPerBaseLot: string;
    positionBaseLots: string; paymentQuoteLots: string }[] = [];
  let books = saved?.books ?? 0;
  let timers = saved?.timers ?? 0;
  const flowFrames: PhoenixLiveFillFrame[] = saved?.flowFrames ?? [];
  const basisFrames: PhoenixBasisFrame[] = saved?.basisFrames ?? [];
  let context = saved ? saved.context : source.initialContext;
  let fundingGaps = saved?.fundingGaps ?? 0;
  let endingAt = saved?.endingAt;
  let retryResidualExits = saved?.retryResidualExits ?? false;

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

  function price({ leg, side, decisionAt, reduceBaseLots }: DirectionalProposal) {
    const frame = freshBook(decisionAt);
    const mid = frame?.book && midpoint(frame.book);
    if (!mid) return;
    const quantity = reduceBaseLots ?? usdToQuoteLots(execution.notionalUsd) * scale / mid;
    if (quantity <= 0n) return;
    return { requestedBaseLots: String(quantity), limitPriceQuoteLotsPerUnit: String(cappedPrice(mid, execution.capBps, tick, side ?? (leg === 'entry' ? 'buy' : 'sell'))) };
  }

  function match(intent: DirectionalIntent, at = intent.arrivalAt): ShadowFill {
    const frame = freshBook(at);
    if (at - intent.arrivalAt > 1000) return { filled:0n, turnover:0n, fee:0n, reason:'arrival-expired' };
    const book = frame?.book;
    if (!book || !intent.terms) return { filled: 0n, turnover: 0n, fee: 0n, reason: !intent.terms ? 'no-price-at-decision' : 'no-fresh-book-at-arrival' };
    const side = intent.side ?? (intent.leg === 'entry' ? 'buy' : 'sell');
    const levels = side === 'buy' ? book.asks : book.bids;
    const depth = visibleDepth(levels, BigInt(intent.terms.limitPriceQuoteLotsPerUnit), tick, side, rules);
    const result = fillDisplayedDepth(depth, BigInt(intent.terms.requestedBaseLots), scale, feeRate);
    return { ...result, slot: book.slot, bookAgeMs: at - frame.at,
      ...(result.remaining > 0n && { reason: result.filled ? 'insufficient-depth' : 'no-liquidity-within-cap' }) };
  }

  if (saved && (!continuous || journalFor || saved.variants.length !== source.variants.length)) throw new Error('Invalid paper checkpoint scope.');
  const variants = source.variants.map((variant, index) => ({ reference: labVariantRef(variant.draft),
    engine: startDirectionalLoop(lock.startedAt, { ...execution, direction:variant.draft.direction, entryCutoffAt: cutoffAt, bookWindow:minuteWindow, deferredSettlement:minuteWindow }, price, journalFor?.(labVariantRef(variant.draft)), saved?.variants[index],
      continuous ? e => updates.push({...e,reference:labVariantRef(variant.draft),action:e.kind,at:e.receivedAt}) : undefined) }));

  function dispatch(variant: typeof variants[number], event: DirectionalEvent, at: number) {
    const packet = variant.engine.next(event, at);
    const result = variant.engine.ingest(packet);
    if (result.kind === 'intent') intents.push({ reference: variant.reference, ...result.intent });
    return result;
  }

  function settle(variant: typeof variants[number], at: number) {
    const arrival = dispatch(variant, { kind: 'timer', action: 'arrival' }, at);
    if (arrival.kind !== 'arrival') throw new Error('Directional timer did not release its order.');
    const { intent } = arrival;
    if (continuous) updates.push({at,action:'arrival',reference:variant.reference,orderId:intent.orderId,scheduledAt:intent.arrivalAt});
    const fill: ShadowFill = resolveSettlement ? resolveSettlement(variant.reference,intent,at) : match(intent,at);
    if (resolveSettlement) {
      const limit = BigInt(intent.terms?.limitPriceQuoteLotsPerUnit ?? 0);
      const value = fill.filled * limit;
      if (fill.filled < 0n || fill.turnover < 0n || fill.fee < 0n ||
          (fill.filled === 0n ? fill.turnover !== 0n || fill.fee !== 0n : fill.turnover === 0n) ||
          ((intent.side ?? (intent.leg==='entry'?'buy':'sell'))==='buy' ? fill.turnover * scale > value : fill.turnover * scale < value))
        throw Error('Recorded settlement disagrees with the directional order.');
    }
    const event = { kind: 'account' as const, orderId: intent.orderId, filledBaseLots: String(fill.filled) };
    const account = dispatch(variant, event, at);
    if (account.kind !== 'account') throw new Error('Directional fill did not reach the paper account.');
    if(continuous) updates.push({at,action:"settled",reference:variant.reference,orderId:intent.orderId});
    accounts.push({ reference: variant.reference, at, ...event, leg: intent.leg, ...(intent.side && {side:intent.side}),
      positionBaseLots: String(account.after), quoteLots: String(fill.turnover), feeQuoteLots: String(fill.fee),
      reason: fill.reason, slot: fill.slot, bookAgeMs: fill.bookAgeMs });
  }

  function advance(until: number, inclusive: boolean) {
    for (;;) {
      const at = Math.min(...variants.map(({ engine }) => Math.min(engine.nextArrivalAt, engine.exitDueAt)));
      if (at > until || at === until && !inclusive) break;
      for (const variant of variants) {
        if (variant.engine.nextArrivalAt === at) {
          settle(variant, at);
        }
        if (variant.engine.exitDueAt === at) dispatch(variant, { kind: 'timer', action: 'exit' }, at);
      }
    }
  }

  const loop = createOrderedLoop<DirectionalShadowInput, void>(lock.startedAt, ({ event, receivedAt: at }) => {
    updates=[];
    if (endingAt !== undefined) throw new Error('Unexpected input after the directional tape ended.');
    if (event.kind === 'exit-policy') {
      if (!continuous || event.policy !== residualExitPolicy || retryResidualExits) throw new Error('Invalid paper exit policy cutover.');
      retryResidualExits = true;
      return;
    }
    if (!minuteWindow) advance(at, false);
    if (event.kind === 'book') {
      const book = parseBookSnapshot(event.book);
      if (!book) throw new Error('Malformed Phoenix directional book.');
      if (minuteWindow && (!midpoint(book) || book.bids[0][0] >= book.asks[0][0] || at - (event.observedAt ?? at) > 1000 ||
          (book.transport === 'http' && (book.requestedAt > at || at - book.requestedAt > 1000)))) {
        for (const v of variants) if (v.engine.pendingIntent) dispatch(v, {kind:'discard-pending'}, at);
        frames.length = 0;
        return;
      }
      frames.push({ at, book });
      books++;
    } else if (event.kind === 'book-gap') {
      if (minuteWindow) frames.length = 0;
      frames.push({at});
      if (minuteWindow) for (const v of variants) if (v.engine.pendingIntent) dispatch(v, {kind:'discard-pending'}, at);
    }
    else if (event.kind === 'timer') timers++;
    else if (event.kind === 'perp-flow' || event.kind === 'perp-basis') {
      if (minuteWindow) return;
      if (!Number.isSafeInteger(event.frame.receivedAt) || event.frame.receivedAt > at) throw new Error('Auxiliary evidence precedes receipt.');
      if (event.kind === 'perp-flow') {
        if (continuous && flowFrames.length > 1) {
          const last = flowFrames[flowFrames.length - 1];
          if (last.receivedAt < at && (last.kind === 'ready' || last.kind === 'gap' || last.kind === 'end'))
            flowFrames.splice(0,flowFrames.length - 1);
        }
        flowFrames.push(event.frame);
      }
      else basisFrames.push(event.frame);
    } else if (event.kind === 'cross-venue-context') {
      if (event.market !== execution.market || (!continuous && context) || event.context.receivedAt > at) throw new Error('Unexpected CoinGecko snapshot.');
      context = event.context;
      if (minuteWindow) minuteBars.snapshotId = sha256(JSON.stringify(context));
    } else if (event.kind === 'funding-gap') fundingGaps++;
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
    if (minuteWindow) {
      if (event.kind !== 'book') return;
      const mid = Number(midpoint(event.book)) / 1e6;
      const start = Math.floor(at / 60_000) * 60_000;
      minuteBars.firstSlot ??= event.book.slot;
      for (const v of variants) if (v.engine.nextArrivalAt <= at) settle(v, at);
      // Minute graphs consume completed bars and the latest book only.
      frames.splice(0, frames.length - 1);
      if (minuteBars.current?.at === start) {
        minuteBars.current.high = Math.max(mid, minuteBars.current.high);
        return;
      }
      const last = minuteBars.current;
      minuteBars.bars = last?.at === start - 60_000 ? [...minuteBars.bars.slice(-14), last] : [];
      minuteBars.current = {at:start, high:mid};
      const observed = graph.evaluate(event.book, () => undefined, query => phoenixMetric(event.book, query, {
        at, prior: () => undefined, entryDepth: () => entryDepthPercent(execution, event.book, rules), context,
        basis: () => basisAt(basisFrames, at), flow: ago => phoenixLiveFlowAt(flowFrames, at, ago),
      }), undefined, {at,bars:minuteBars.bars});
      if(continuous){
        packetValues=observed.values;
        updates.push({at,action:'breakout inputs',midpoint:mid,completedMinutes:minuteBars.bars.length,
          priorHigh:minuteBars.bars.length===15?Math.max(...minuteBars.bars.map(b=>b.high)):null,contextAt:context?.receivedAt??null});
      }
      const alignment = {experiment_id:source.id, cohort_start_slot:minuteBars.firstSlot, coingecko_snapshot_id:minuteBars.snapshotId,
        window_at:start, decision_at:at, slot:event.book.slot};
      const dispersion = observed.values['metric-cross_venue_price_dispersion_bps'] ??
        contractPriceDispersion(context,at);
      const actions: PairWindow['actions'] = [];
      for (const [index, rule] of observed.outputs.entries()) {
        const v = variants[index], engine = v.engine;
        const gate = source.variants[index].draft.conditions?.find(c => c.metric === 'cross_venue_price_dispersion_bps');
        let action: string, leg: 'enter'|'exit'|'hold' = 'hold';
        if (engine.pendingIntent) action = 'Order pending';
        else if (engine.position && (engine.exitDueAt <= at || engine.canRetryExit(at))) {
          dispatch(v, engine.exitDueAt <= at ? {kind:'timer',action:'exit'} : {kind:'retry-exit'}, at);
          action = 'Reduce remaining position'; leg = 'exit';
        } else if (engine.position) action = 'Holding position';
        else if (rule.base === null) action = 'Warming 15-minute breakout';
        else if (!rule.base) action = 'Below prior 15-minute high';
        else if (!rule.passes) action = gate && typeof dispersion !== 'number' ? 'Awaiting eight fresh CoinGecko contract prices' :
          gate && gate.operator === 'lte' && typeof dispersion === 'number' && dispersion > gate.threshold ? 'Price dispersion above ' + gate.threshold + ' bps' : 'Entry condition did not pass';
        else {
          const entry = dispatch(v,{kind:'market',windowAt:start},at);
          leg = entry.kind === 'intent' && entry.intent.terms ? 'enter' : 'hold';
          action = leg === 'enter' ? 'Above prior 15-minute high' : 'No executable entry';
        }
        actions.push(leg);
        decisions.push({at,windowAt:start,reference:v.reference,action,alignment,...(gate && typeof dispersion==='number' && {dispersionBps:dispersion})});
      }
      windows.push({...alignment,book:event.book, received_at:event.observedAt ?? at, snapshot_age_ms:context?.status==='available'?at-context.receivedAt:null,
        snapshot_usable:typeof dispersion==='number',actions});
      return;
    }
    advance(at, true);
    if (retryResidualExits && event.kind === 'book' && midpoint(event.book)) {
      for (const variant of variants) {
        if (variant.engine.canRetryExit(at)) dispatch(variant, { kind: 'retry-exit' }, at);
      }
      advance(at, true);
    }
    if (continuous && frames.length > 256 && frames[0].at < at - 45_000) {
      const keep = frames.findIndex(frame => frame.at >= at - 22_000);
      frames.splice(0, keep < 0 ? frames.length - 1 : Math.max(0, keep - 1));
    }
    if (continuous && basisFrames.length > 128) basisFrames.splice(0, basisFrames.length - 2);
    if (event.kind !== 'book' || at < firstSignalAt || at >= cutoffAt) return;
    const prior = (lookback: number) => freshBook(at - lookback)?.book;
    const observed = graph.evaluate(event.book, prior, query => phoenixMetric(event.book, query, {
      at, prior, entryDepth: () => entryDepthPercent(execution, event.book, rules), context,
      basis: () => basisAt(basisFrames, at),
      flow: ago => phoenixLiveFlowAt(flowFrames, at, ago),
    }), ago => priorWindowBooks(frames, at, ago, row => row.at, row => row.book));
    if (continuous){
      packetValues=observed.values;
      if(updates.length)updates.push({at,action:'graph evaluated'});
    }
    if (lock.protocol === graphProtocol) signals.push({ at, slot: event.book.slot, ...observed });
    const momentum = observed.values[midpointNodeId(4_000)];
    const bidDepth = observed.values[bidDepthNodeId];
    if ((graphSpec.version !== 'v0cap-phoenix-signal-graph-v3' && typeof momentum !== 'number') || (graphSpec.version === 'v0cap-phoenix-signal-graph-v1' && observed.outputs.some(rule => rule.passes === null))) return;
    const windowAt = firstSignalAt + Math.floor((at - firstSignalAt) / windowMs) * windowMs;
    observed.outputs.forEach((rule, index) => {
      if (rule.passes === null) {
        if (source.variants[index].draft.conditions?.some(c => c.metric === 'relative_perp_premium_bps')) {
          decisions.push({at,windowAt,reference:rule.reference,action:'Awaiting fresh premium inputs'});
        }
        return;
      }
      const result = rule.passes ? dispatch(variants[index], { kind: 'market', windowAt }, at) : undefined;
      decisions.push({ at, windowAt, reference: rule.reference, momentumBps: typeof momentum === 'number' ? momentum : undefined, bidDepthSharePct: typeof bidDepth === 'number' ? bidDepth : undefined,
        action: !rule.base ? (source.variants[index].draft.kind === 'momentum' ? 'below-momentum' : 'base-rule-missed') : rule.blocked ? 'rule-skip' : result?.kind === 'skip' ? result.reason : 'submit-entry' });
    });
    advance(at, true);
  }, saved?.cursor);

  function finish(inputSha256: string) {
    if (continuous || endingAt === undefined || endingAt < lock.throughAt || !books || !timers || variants.some(({ engine }) =>
      Number.isFinite(engine.nextArrivalAt) || Number.isFinite(engine.exitDueAt))) throw new Error('Directional tape ended before the locked paper run finished.');
    const signalLedger = lock.protocol === graphProtocol ? ndjson(signals) : undefined;
    const files = { 'decisions.ndjson': ndjson(decisions), 'order-intents.ndjson': ndjson(intents), 'account-events.ndjson': ndjson(accounts), 'funding.ndjson': ndjson(funding),
      ...(signalLedger !== undefined && { 'signals.ndjson': signalLedger }) };
    const receipt = { mode: 'paper', protocol: lock.protocol, market: execution.market, sourceCommitment: source.commitment,
      lockSha256: sha256(document(lock)), inputSha256, decisions: decisions.length, intents: intents.length, accountEvents: accounts.length,
      decisionSha256: sha256(files['decisions.ndjson']), intentSha256: sha256(files['order-intents.ndjson']),
      accountSha256: sha256(files['account-events.ndjson']), fundingSha256: sha256(files['funding.ndjson']),
      ...(signalLedger !== undefined && { signalGraphSha256: graph.hash, signalRows: signals.length, signalSha256: sha256(signalLedger) }),
      books, timers, fundingRows: funding.length, fundingGaps, variants: variants.map(({ reference, engine }) => ({ reference, endingBaseLots: String(engine.position) })) };
    return { ...files, 'receipt.json': document(receipt) };
  }
  function takeContinuousChanges() {
    if (!continuous) throw new Error('Only continuous sessions drain incremental evidence.');
    const values=packetValues;packetValues=undefined;
    if(values&&!decisions.length)updates.push({at:loop.cursor().receivedThrough,action:'signal readings',values});
    return { ...(values && decisions.length && {signalReadings:[values]}), ...(minuteWindow && {windows:windows.splice(0)}), decisions: decisions.splice(0), intents: intents.splice(0), accounts: accounts.splice(0), funding: funding.splice(0) };
  }
  function checkpoint(): ShadowCheckpoint {
    if (!continuous || journalFor || decisions.length || intents.length || accounts.length || funding.length)
      throw new Error('Checkpoint requires a drained continuous paper packet.');
    return { cursor: loop.cursor(), books, timers, fundingGaps, endingAt, retryResidualExits, frames, flowFrames, basisFrames,
      context, ...(minuteWindow && {minuteBars}), variants: variants.map(v => v.engine.checkpoint()) };
  }
  return { ...loop, trace:()=>updates, finish, takeContinuousChanges, checkpoint, inspect: () => ({ books, timers, intents: intents.length, ...(lock.protocol === graphProtocol &&
    { signals: signals.length, lastSignal: signals[signals.length - 1] ?? null }), lastBookAt: frames[frames.length - 1]?.at ?? null,
    variants: variants.map(({ reference, engine }) => ({ reference, positionBaseLots: String(engine.position),
      nextExitAt: Number.isFinite(engine.exitDueAt) ? engine.exitDueAt : null, openOrder: engine.pendingIntent ?? null })) }) };
}
