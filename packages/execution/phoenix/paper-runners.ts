import { feeRateToMicro, usdToQuoteLots } from '@ellipsis-labs/rise';
import { createOrderedLoop } from '../event-loop.ts';
import { document } from '../artifacts.ts';
import { sha256 } from '../order-evidence.ts';
import { createOrderJournal, type OrderJournalEvent } from '../order-journal.ts';
import type { OrderSide } from '../strategy.ts';
import { midpoint, cappedPrice, visibleDepth, refreshDisplayedDepth, fillDisplayedDepth, roundUp } from './displayed-fill.ts';
import { makerPublicPrint } from './maker-matching.ts';
import { parseMakerEvent, type MakerEvent } from './maker-runtime.ts';
import { validatePhoenixReplayRules, type PhoenixReplayRules } from './rules.ts';
import { isPhoenixSymbol } from './market.ts';
import { createTaSignal, validateTa, type TaSpec } from './ta-runner.ts';

export type GridSpec = { kind: 'grid'; levelsPerSide: number; spacingTicks: number; lots: number; maxInventoryLots: number };
export type RunnerSpec = GridSpec | TaSpec;
export type RunnerMarket = PhoenixReplayRules & { makerFee: number };
type Order = { id: string; side: OrderSide; price: bigint; lots: bigint; due: number; rung?: number; active: boolean };
type GridRung = { side: OrderSide; price: bigint };
type JournalChange<E = OrderJournalEvent> = E extends OrderJournalEvent ? Omit<E, 'eventId' | 'orderId' | 'receivedAt'> : never;
type Detail = { at: number; action: string; orderId?: string; reason?: string; [key: string]: unknown };

export function startPhoenixRunner(inputRules: RunnerMarket, inputSpec: RunnerSpec, tapeHash: string, observe?: (detail: Detail)=>void, inspect?: (detail: Detail)=>void) {
  const rules = structuredClone(inputRules), spec = structuredClone(inputSpec);
  validatePhoenixReplayRules(rules);
  if (!isPhoenixSymbol(rules.symbol) || !/^[a-f0-9]{64}$/.test(tapeHash) ||
      !Number.isFinite(rules.makerFee) || rules.makerFee < 0 || rules.makerFee >= 1 ||
      !Number.isSafeInteger(spec.lots) || spec.lots < 1 || spec.lots > 1_000_000_000)
    throw new Error('Invalid runner market, fees, tape hash or lot size.');
  if (spec.kind === 'ta') validateTa(spec);
  else if (spec.kind !== 'grid' || !Number.isSafeInteger(spec.levelsPerSide) || spec.levelsPerSide < 1 || spec.levelsPerSide > 50 ||
      !Number.isSafeInteger(spec.spacingTicks) || spec.spacingTicks < 1 || !Number.isSafeInteger(spec.maxInventoryLots) ||
      spec.maxInventoryLots < spec.lots || spec.maxInventoryLots > 1_000_000_000)
    throw new Error('Invalid grid spacing, level count or inventory cap.');
  const terms = { version: 'phoenix-runner-paper-v2', rules, spec, tapeHash, latencyMs: 250, bookMaxAgeMs: 1000, feedMaxAgeMs: 3000 };
  const runId = sha256(document(terms)), journal = createOrderJournal();
  const scale = 10n ** BigInt(rules.baseLotsDecimals), tick = BigInt(rules.tickSize) * scale;
  const trace: Detail[] = [], orders = new Map<string, Order>(), rungs: GridRung[] = [];
  const seen = new Set<string>();
  let clock = 0, nextId = 0, ended = false, feedAt = -Infinity;
  let cash = 0n, fees = 0n, volume = 0n, fills = 0;
  let frame: Extract<MakerEvent,{kind:'book'}> | undefined;
  let signal = spec.kind === 'ta' ? createTaSignal(spec) : undefined;
  let bar: { start: number; close: number; completeStart: boolean } | undefined;
  const books = { buy: new Map<bigint,bigint>(), sell: new Map<bigint,bigint>() };
  const available = { buy: new Map<bigint,bigint>(), sell: new Map<bigint,bigint>() };
  const fresh = (at: number) => frame && at - (frame.book.transport === 'http' ? frame.book.requestedAt : frame.at) <= terms.bookMaxAgeMs;
  let logged = 0;
  function log(action: string, detail: Omit<Detail,'at'|'action'> = {}) { const entry = {at:clock,action,...detail}; logged++; if (observe) observe(entry); else trace.push(entry); }
  function record(order: Order, change: JournalChange) {
    journal.append([{ ...change, eventId: order.id + '/' + logged, orderId: order.id, receivedAt: clock } as OrderJournalEvent]);
    log(change.kind, { orderId: order.id, ...change });
  }
  function post(side: OrderSide, price: bigint, lots: bigint, rung?: number) {
    const order = { id: runId.slice(0,16) + '-' + ++nextId, side, price, lots, rung, due: clock + terms.latencyMs, active: false };
    orders.set(order.id, order);
    record(order, { kind: 'intent', side, requestedBaseLots: String(lots), limitPriceQuoteLotsPerUnit: String(price) });
  }
  function finishOrder(order: Order, reason: string) {
    const state = journal.order(order.id)!;
    if (!order.active) record(order, {kind:'rejected'});
    else if (state.status !== 'filled') record(order, {kind:'cancelled',releasedBaseLots:String(BigInt(state.acceptedBaseLots)-BigInt(state.filledBaseLots))});
    log('ended', {orderId:order.id, reason});
    orders.delete(order.id);
  }
  function filled(order: Order, qty: bigint, turnover: bigint, fee: bigint) {
    if (!qty) return;
    cash += (order.side === 'buy' ? -turnover : turnover) - fee;
    fees += fee; volume += qty; fills++;
    record(order, { kind:'fill', filledBaseLots:String(qty) });
    log('execution', { orderId:order.id, side:order.side, lots:String(qty), turnoverAtoms:String(turnover), feeAtoms:String(fee) });
  }
  function activate(order: Order) {
    inspect?.({action:'arrival',orderId:order.id,at:clock,scheduledAt:order.due,slot:frame?.book.slot,bookAt:frame?.at});
    if (!fresh(clock) || !frame || (spec.kind === 'grid' && clock-feedAt > terms.feedMaxAgeMs))
      return finishOrder(order,'market data unavailable at arrival');
    const opposite = order.side === 'buy' ? frame.book.asks[0][0] : frame.book.bids[0][0];
    const crosses = order.side === 'buy' ? order.price >= usdToQuoteLots(opposite) : order.price <= usdToQuoteLots(opposite);
    if (spec.kind === 'grid' && crosses) return finishOrder(order,'post-only price crossed');
    order.active = true;
    record(order,{kind:'ack',acceptedBaseLots:String(order.lots)});
    if (spec.kind === 'grid') return;
    const depth = new Map([...available[order.side]].filter(([p]) => order.side === 'buy' ? p <= order.price : p >= order.price));
    const fill = fillDisplayedDepth(depth,order.lots,scale,BigInt(feeRateToMicro(rules.takerFee)));
    for (const [price,left] of depth) available[order.side].set(price,left);
    filled(order,fill.filled,fill.turnover,fill.fee);
    finishOrder(order, fill.remaining ? 'IOC remainder at price cap' : 'filled');
  }
  function updateGrid(mid: bigint) {
    if (spec.kind !== 'grid' || !frame) return;
    if(clock-feedAt > terms.feedMaxAgeMs) {
      inspect?.({action:'grid paused',at:clock,reason:'Stale trade feed'});
      return;
    }
    const step = BigInt(spec.spacingTicks)*tick;
    if (!rungs.length) {
      const center = mid / tick * tick;
      if (center <= BigInt(spec.levelsPerSide)*step) throw new Error('Grid would quote a nonpositive price.');
      for (let n=1; n<=spec.levelsPerSide; n++) {
        rungs.push({side:'buy',price:center-BigInt(n)*step},{side:'sell',price:center+BigInt(n)*step});
      }
      log('grid-anchored',{centerUsd:Number(center)/1e6});
    }
    const reserved = {buy:0n,sell:0n}, occupied = new Set<number>();
    for (const order of orders.values()) {
      occupied.add(order.rung!);
      reserved[order.side] += order.lots - BigInt(journal.order(order.id)!.filledBaseLots);
    }
    const checks:unknown[]=[];
    for (const [i,rung] of rungs.entries()) {
      const {side,price} = rung, qty = BigInt(spec.lots);
      const capacity = BigInt(spec.maxInventoryLots) + (side === 'buy' ? -journal.position : journal.position) - reserved[side];
      const reason=occupied.has(i)?'occupied':qty>capacity?'inventory cap':
        (side === 'buy' ? price >= usdToQuoteLots(frame.book.asks[0][0]) : price <= usdToQuoteLots(frame.book.bids[0][0]))?'would cross':'post';
      if(inspect) checks.push({side,priceUsd:Number(price)/1e6,capacityLots:String(capacity),reason});
      if(reason!=='post')continue;
      reserved[side] += qty;
      post(side,price,qty,i);
    }
    inspect?.({action:'grid checks',at:clock,positionLots:String(journal.position),lots:spec.lots,checks});
  }
  function prints(event: Extract<MakerEvent,{kind:'fills'}>) {
    if (spec.kind !== 'grid') return;
    const batch = new Set<string>();
    for (const trade of event.fills) {
      if (seen.has(trade.signature)) continue;
      batch.add(trade.signature);
      if (!fresh(clock) || clock-feedAt > terms.feedMaxAgeMs || trade.eventAt > clock || clock-trade.eventAt > terms.feedMaxAgeMs) continue;
      const print = makerPublicPrint(trade,rules,tick);
      if (!print) continue;
      let budget: bigint = print.lots;
      const eligible = [...orders.values()].filter(o => o.active && o.due < trade.eventAt && o.side === print.side &&
        (o.side === 'buy' ? o.price > print.price : o.price < print.price));
      eligible.sort((a,b) => a.price === b.price ? a.due-b.due : (a.price>b.price ? 1:-1)*(a.side==='buy'?-1:1));
      for (const o of eligible) {
        if (!budget) break;
        const left = o.lots-BigInt(journal.order(o.id)!.filledBaseLots), qty = left < budget ? left : budget;
        const turnover = qty*o.price/scale;
        filled(o,qty,turnover,roundUp(turnover*BigInt(feeRateToMicro(rules.makerFee)),1_000_000n));
        budget -= qty;
        if (qty === left) {
          const step = BigInt(spec.spacingTicks)*tick;
          rungs[o.rung!] = {side:o.side==='buy'?'sell':'buy',price:o.price+(o.side==='buy'?step:-step)};
          finishOrder(o,'filled through resting price');
        }
      }
    }
    for (const signature of batch) seen.add(signature);
  }
  function clearBooks() {
    frame = undefined;
    for (const side of ['buy','sell'] as const) { books[side].clear(); available[side].clear(); }
    if (spec.kind === 'ta') { signal=createTaSignal(spec); bar=undefined; }
  }
  function onBook(event: Extract<MakerEvent,{kind:'book'}>) {
    const mid = midpoint(event.book);
    if (!mid || event.book.bids[0][0]>=event.book.asks[0][0] || (event.book.transport === 'http' &&
        (event.book.requestedAt > event.at || event.at - event.book.requestedAt > terms.bookMaxAgeMs))) { clearBooks(); return; }
    frame = event;
    for (const side of ['buy','sell'] as const) {
      const levels = side==='buy'?event.book.asks:event.book.bids;
      const depth = visibleDepth(levels,usdToQuoteLots(levels[levels.length-1][0]),tick,side,rules);
      available[side] = refreshDisplayedDepth(books[side],depth,available[side]);
      books[side] = depth;
    }
    if (spec.kind==='grid') return;
    const start = Math.floor(clock/spec.barMs)*spec.barMs;
    if (bar && start===bar.start+spec.barMs && bar.completeStart) {
      const {action: side, ...reading} = signal!(bar.close);
      log('bar-close',{barEnd:start,...reading, signal:side});
      inspect?.({action:'position check',at:clock,positionLots:String(journal.position),openOrders:orders.size,
        rule:spec.rule,close:bar.close,reason:!side?'No crossing':orders.size?'Order pending':
          (side==='buy'?journal.position===0n:journal.position>0n)?'Submit '+side:'Position blocks '+side});
      if (side && !orders.size && (side==='buy' ? journal.position===0n : journal.position>0n))
        post(side,cappedPrice(mid,spec.capBps,tick,side),side==='buy'?BigInt(spec.lots):journal.position);
    }
    const completeStart = bar?.start===start ? bar.completeStart : bar?.start===start-spec.barMs || clock===start;
    if (bar && start>bar.start+spec.barMs) signal=createTaSignal(spec);
    bar={ start, close:Number(mid)/1e6, completeStart };
  }
  const loop = createOrderedLoop<MakerEvent,void>(0, ({event,receivedAt}) => {
    if (ended || event.at !== receivedAt) throw new Error('Invalid runner event clock or packet after end.');
    function advance(at: number) {
      if (frame && !fresh(at)) clearBooks();
      if (spec.kind==='grid' && (!frame || at-feedAt>terms.feedMaxAgeMs))
        for (const o of orders.values()) finishOrder(o,'stale market data');
    }
    for (const o of orders.values()) if (!o.active && o.due < receivedAt) {
      clock=o.due; advance(clock); if (orders.has(o.id)) activate(o);
    }
    clock=receivedAt;
    advance(clock);
    if (event.kind==='book-gap') clearBooks();
    if (event.kind==='fill-gap') feedAt=-Infinity;
    if (event.kind==='end') {
      for (const o of orders.values()) finishOrder(o,'end of tape');
      ended=true; return;
    }
    if (event.kind==='fills') prints(event);
    if (event.kind==='ready' || (feedAt!==-Infinity && (event.kind==='pulse' || event.kind==='fills'))) feedAt=clock;
    if (event.kind==='book') onBook(event);
    advance(clock);
    for (const o of orders.values()) if (!o.active && o.due===clock) activate(o);
    if (event.kind==='book' && frame && spec.kind==='grid') updateGrid(midpoint(frame.book)!);
  });
  return { runId, ingest(packet: Parameters<typeof loop.ingest>[0]) {
    loop.ingest({...packet,event:parseMakerEvent(JSON.stringify(packet.event))});
  }, report() {
    const mark = frame && fresh(clock) ? midpoint(frame.book) : undefined;
    return {runId,terms,complete:ended,orders:nextId,fills,filledLots:String(volume),positionLots:String(journal.position),
      feesUsd:Number(fees)/1e6, markedPnlBeforeFundingUsd:journal.position===0n?Number(cash)/1e6:mark===undefined?null:Number(cash+journal.position*mark/scale)/1e6,
      ledgerHash:sha256(document(trace)),trace:[...trace]};
  }};
}
