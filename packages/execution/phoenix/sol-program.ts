import { createOrderedLoop } from '../event-loop.ts';
import { startDirectionalLoop, type DirectionalEvent, type DirectionalLeg, type DirectionalTerms } from '../directional-loop.ts';
import { clientOrderId } from '../order-evidence.ts';
import { cappedPrice, midpoint } from './displayed-fill.ts';
import { parseBookSnapshot, type BookSnapshot } from './market.ts';
import { compilePhoenixSignalGraph, type PhoenixSignalGraph } from './signal-graph.ts';

export type SolProgram = {
  market: 'SOL-PERP'; graph: PhoenixSignalGraph; tickSize: number; baseLotsDecimals: number;
  takerFee: number; holdMs: number; capBps: number; maxEntryQuoteLots: string;
};
export type SolOrder = DirectionalTerms & {
  market: 'SOL-PERP'; leg: DirectionalLeg; clientOrderId: string; decisionAt: number; slot: number;
};
export type SolInput = { kind: 'book'; book: BookSnapshot } | { kind: 'timer' | 'gap' | 'funding-gap' } |
  { kind: 'funding'; effectiveAt: number; rateQuoteLotsPerBaseLot: string } |
  { kind: 'settlement'; clientOrderId: string; filledBaseLots: string; positionBaseLots: string; quoteLots: string; feeQuoteLots: string };

export function startSolProgram(program: SolProgram, session: string, startedAt: number) {
  const graph = compilePhoenixSignalGraph(program.graph);
  const history: { at: number; book: BookSnapshot }[] = [];
  const scale = 10n ** BigInt(program.baseLotsDecimals);
  const tick = BigInt(program.tickSize) * scale;
  let fundingAt = -Infinity;
  let entryAttempted = false;
  let outstanding: SolOrder | undefined;
  let fees = 0n;
  let cash = 0n;
  function bookAt(at: number) {
    for (let i = history.length - 1; i >= 0; i--) {
      const frame = history[i];
      if (frame.at <= at) return at - frame.at <= 1000 ? frame.book : undefined;
    }
  }
  const engine = startDirectionalLoop(startedAt, { holdMs: program.holdMs, latencyMs: 0, deferredSettlement: true }, proposal => {
    const book = bookAt(proposal.decisionAt);
    const mid = book && midpoint(book);
    if (!mid) return;
    const limit = cappedPrice(mid, program.capBps, tick, proposal.leg === 'entry' ? 'buy' : 'sell');
    if (limit <= 0n || (proposal.leg === 'entry' && limit > BigInt(program.maxEntryQuoteLots) * scale)) return;
    return { requestedBaseLots: '1', limitPriceQuoteLotsPerUnit: String(limit) };
  });
  const dispatch = (event: DirectionalEvent, at: number) => engine.ingest(engine.next(event, at));
  let values:ReturnType<typeof graph.evaluate>['values']|undefined;
  let reason:string|undefined;
  const stream = createOrderedLoop<SolInput, SolOrder | undefined>(startedAt, ({ event, receivedAt: at }) => {
    values=undefined;
    reason=undefined;
    if (event.kind === 'settlement') {
      const pending = engine.pendingIntent;
      if (!outstanding || !pending || event.clientOrderId !== outstanding.clientOrderId ||
          ![event.filledBaseLots, event.positionBaseLots, event.quoteLots, event.feeQuoteLots].every(value => /^\d{1,25}$/.test(value)))
        throw new Error('Unmatched Phoenix IOC settlement.');
      const filled = BigInt(event.filledBaseLots);
      const buy = outstanding.leg === 'entry';
      const turnover = BigInt(event.quoteLots);
      if (engine.position + (buy ? filled : -filled) !== BigInt(event.positionBaseLots) ||
          (filled === 0n ? turnover !== 0n || BigInt(event.feeQuoteLots) !== 0n : turnover === 0n) ||
          (buy ? turnover * scale > filled * BigInt(outstanding.limitPriceQuoteLotsPerUnit) :
            turnover * scale < filled * BigInt(outstanding.limitPriceQuoteLotsPerUnit))) throw new Error('Venue position or turnover disagrees with order.');
      dispatch({ kind: 'account', orderId: pending.orderId, filledBaseLots: event.filledBaseLots }, at);
      fees += BigInt(event.feeQuoteLots);
      cash += (buy ? -turnover : turnover) - BigInt(event.feeQuoteLots);
      outstanding = undefined;
      return;
    }
    if (event.kind === 'funding') {
      const result = dispatch(event, at);
      if (result.kind !== 'funding') throw new Error('Invalid funding transition.');
      cash += result.payment;
      fundingAt = Math.max(fundingAt, event.effectiveAt);
      return;
    }
    if (event.kind === 'funding-gap') { fundingAt = -Infinity; return; }
    if (event.kind === 'gap') { history.length = 0; return; }
    if (event.kind === 'book') {
      const book = parseBookSnapshot(event.book);
      if (!book) throw new Error('Invalid SOL-PERP order book.');
      const previous = history.at(-1);
      if (previous && book.slot < previous.book.slot) throw new Error('SOL-PERP book cursor regressed.');
      if (book.transport === 'http' && (book.requestedAt > at || at - book.requestedAt > 1000)) {
        reason='Book too old';
        history.length = 0;
        return;
      }
      while (history.length && history[0].at < at - 5000) history.shift();
      history.push({ at, book });
    }
    const book = bookAt(at);
    if (!book?.bids.length || !book.asks.length || book.bids[0][0] >= book.asks[0][0] || outstanding) {
      reason=outstanding?'Order pending':'No fresh uncrossed book';
      return;
    }
    const closing = engine.position > 0n;
    if (closing) {
      if (at < engine.exitDueAt) { reason='Holding position';return; }
    } else {
      if(entryAttempted){reason='Entry already attempted';return;}
      if(event.kind!=='book')return;
      if(at-fundingAt>=3_600_000){reason='Awaiting fresh funding';return;}
      const reading=graph.evaluate(book,ago=>bookAt(at-ago));
      values=reading.values;
      if(!reading.outputs[0].passes){
        reason=reading.outputs[0].passes===null?'Awaiting signal history':'Entry rule did not pass';
        return;
      }
      entryAttempted = true;
    }
    const decision = dispatch(closing ? { kind: 'timer', action: 'exit' } : { kind: 'market', windowAt: at }, at);
    if (decision.kind !== 'intent') throw new Error('SOL strategy failed to emit its IOC.');
    dispatch({ kind: 'timer', action: 'arrival' }, at);
    if (!decision.intent.terms) {
      reason="No executable price";
      dispatch({ kind: 'account', orderId: decision.intent.orderId, filledBaseLots: '0' }, at);
      return;
    }
    outstanding = { market: 'SOL-PERP', leg: decision.intent.leg, decisionAt: at, slot: book.slot,
      clientOrderId: clientOrderId(session, at, book.slot, closing ? 'sell' : 'buy'), ...decision.intent.terms };
    return { ...outstanding };
  });
  return { ...stream, trace:()=>({values,reason}), state: () => ({ positionBaseLots: String(engine.position), pending: outstanding?.clientOrderId ?? null,
    entryAttempted, feeQuoteLots: String(fees), cashQuoteLots: String(cash) }) };
}
