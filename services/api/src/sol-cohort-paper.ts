import type { PacketUpdate } from '@market-reps/arena-contract';
import { createHash } from 'node:crypto';
import type { BookSnapshot } from '@market-reps/execution/phoenix';
import { feeRateToMicro, usdToQuoteLots } from '@ellipsis-labs/rise';
import { bidDepthSharePct, cappedPrice, fillDisplayedDepth, makerPublicPrint, midpoint, parseBookSnapshot, roundUp, visibleDepth } from '@market-reps/execution/phoenix';
import type { CrossVenuePerpContext, ReplayMarketRules } from '@market-reps/arena-contract';
export type { PairWindow } from './directional-shadow.ts';
import type { DirectionalShadowInput, PairWindow, WindowAlignment as Alignment } from './directional-shadow.ts';
import { eightVenueReading, hour, minute, solCohortDecision, solCohortNames } from './sol-cohort-signals.ts';
import type { Bar, SolCohortRule } from './sol-cohort-signals.ts';

type Side = 'buy' | 'sell';
type Leg = 'entry' | 'exit';
type Order = { id: number; side: Side; leg: Leg; lots: bigint; price: bigint; due: number; posted?: number };
type Row = ReturnType<typeof newRow>;
function newRow(name: SolCohortRule) {
  return { name, position: 0n, cash: 0n, fees: 0n, funding: 0n, realized: 0n, closed: 0, skips: 0, fills: 0,
    windows: 0, tradedWindows: 0, lastEntryWindow: -1, parentLots: 0n, exitAt: Infinity, lastDecision: 'Awaiting Phoenix book',
    inventory: [] as {at: number; position: bigint}[], order: undefined as Order | undefined,
    curve: [0], peak: 0, drawdown: 0 };
}
function initial(start: number, names:readonly SolCohortRule[]) {
  return { firstSlot:null as number|null, snapshotId:null as string|null, lastAt: start, lastBookAt: null as number | null, mid: 0, gaps: 0, window: -1, windows: 0,
    sampleEvery: 1, orderId: 0, flowFrom: Infinity, lastFlow: 0, trades: [] as {at:number; qty:number}[],
    prints: new Map<string,number>(), bars: [] as Bar[], bar: undefined as Bar | undefined,
    previous: undefined as Extract<CrossVenuePerpContext,{status:'available'}> | undefined,
    context: undefined as CrossVenuePerpContext | undefined, settlement: 0, hourlyBps: undefined as number | undefined,
    fundingHours: new Set<number>(), rows: names.map(newRow) };
}
export function solCohortAccount(start: number, rules: ReplayMarketRules & {makerFee:number}, saved?: ReturnType<typeof initial>, options?:{experimentId:string;names:readonly SolCohortRule[];notional:number;pair:boolean}) {
  if (rules.symbol !== 'SOL' || !Number.isFinite(rules.makerFee) || Math.abs(rules.makerFee) >= 1) throw Error('SOL cohort requires the Phoenix maker fee.');
  const state = saved ?? initial(start,options?.names ?? solCohortNames);
  const scale = 10n ** BigInt(rules.baseLotsDecimals), tick = BigInt(rules.tickSize)*scale;
  const maker = (row: Row) => row.name === 'v2-post-only-maker-slicer';
  const net = (row: Row) => Number(row.realized + row.funding)/1e6;
  function fundingGap() {
    return Math.max(0, Math.floor(state.lastAt/hour)-Math.floor(start/hour)-state.fundingHours.size);
  }
  let updates:PacketUpdate[]=[];
  function apply(event: DirectionalShadowInput, received: number) {
    const at = Math.max(start, state.lastAt, received);
    updates=[];
    state.lastAt = at;
    function cancel(row:Row,reason:string){
      if(row.order)updates.push({at,reference:row.name,action:'cancelled',orderId:row.order.id,reason,releasedBaseLots:String(row.order.lots)});
      row.order=undefined;
    }
    const decisions: {reference:string;action:string; dispersionBps?:number; contextAt?:number; oiGrowthPct?:number; medianFundingPct?:number; alignment?:Alignment}[] = [];
    const windows: PairWindow[] = [];
    const accounts: {reference:string;leg:Leg;side:Side;filledBaseLots:string;quoteLots:string;feeQuoteLots:string; orderId:number}[] = [];
    const funding: {reference:string;paymentQuoteLots:string}[] = [];
    const intents: {reference:string;orderId:number;leg:Leg;side:Side;price:string;lots:string}[] = [];
    const delta = options?.pair ? {decisions,accounts,funding,intents,windows} : {decisions,accounts,funding,intents};
    function fill(row: Row, order: Order, qty: bigint, turnover: bigint, fee: bigint) {
      if (qty <= 0n) return;
      row.fills++;
      const sign = order.side === 'buy' ? 1n : -1n;
      row.position += sign*qty;
      row.cash -= sign*turnover;
      row.fees += fee;
      row.inventory.push({at,position:row.position});
      if (order.leg === 'entry') {
        if (row.lastEntryWindow !== state.window) row.tradedWindows++;
        row.lastEntryWindow = state.window;
        if (row.exitAt === Infinity) row.exitAt = row.name.includes('funding') ? (Math.floor(at/hour)+1)*hour+minute : at+15*minute;
      }
      if (row.position === 0n) {
        row.closed++;
        row.parentLots = 0n;
        row.realized = row.cash-row.fees;
        row.exitAt = Infinity;
      }
      updates.push({at,reference:row.name,action:'fill',orderId:order.id,filledBaseLots:String(qty),positionBaseLots:String(row.position)});
      accounts.push({reference:row.name,leg:order.leg,side:order.side,orderId:order.id,filledBaseLots:String(qty),quoteLots:String(turnover),feeQuoteLots:String(fee)});
    }
    if (event.kind === 'cross-venue-context' && event.market === 'SOL-PERP' && event.context.receivedAt <= at) {
      if (state.context?.status === 'available') state.previous = state.context;
      state.context = event.context;
      state.snapshotId = createHash('sha256').update(JSON.stringify(event.context)).digest('hex');
    }
    if (event.kind === 'funding' && event.effectiveAt > start && !state.fundingHours.has(event.effectiveAt)) {
      const rate = BigInt(event.rateQuoteLotsPerBaseLot);
      state.fundingHours.add(event.effectiveAt);
      if (event.effectiveAt > state.settlement) {
        state.settlement = event.effectiveAt;
        state.hourlyBps = event.hourlyRatePercent === undefined ? undefined : Number(event.hourlyRatePercent)*100;
      }
      for (const row of state.rows) {
        const held = row.inventory.filter(p => p.at < event.effectiveAt).at(-1)?.position ?? 0n;
        const paid = -held*rate;
        row.funding += paid;
        funding.push({reference:row.name,paymentQuoteLots:String(paid)});
        if (!fundingGap()) row.inventory = [...row.inventory.filter(p=>p.at<event.effectiveAt).slice(-1), ...row.inventory.filter(p=>p.at>=event.effectiveAt)];
      }
    }
    if (event.kind === 'book-gap') {
      state.lastBookAt = null; state.gaps++;
      for (const row of state.rows) cancel(row,'Book unavailable');
    }
    if (event.kind === 'perp-flow') {
      const frame = event.frame;
      if (frame.kind === 'ready' || frame.kind === 'gap' || frame.kind === 'end' || at-state.lastFlow>5000) {
        state.flowFrom = frame.kind === 'ready' || frame.kind === 'pulse' || frame.kind === 'fills' ? at : Infinity;
        state.trades = [];
        const row = state.rows.find(maker)!;
        if (row) cancel(row,'Trade feed reset');
      }
      state.lastFlow = at;
      if (frame.kind === 'fills' && state.flowFrom <= at) {
        for (const [signature,time] of state.prints) if (at-time > minute) state.prints.delete(signature);
        const batch = new Set<string>();
        for (const trade of frame.fills) {
          if (state.prints.has(trade.signature) || trade.eventAt>at || trade.eventAt<at-minute) continue;
          batch.add(trade.signature);
          const print = makerPublicPrint(trade,rules,tick);
          if (!print) continue;
          state.trades.push({at:trade.eventAt,qty:Math.sign(trade.takerBase)*Math.abs(trade.takerQuote)});
          const row = state.rows.find(maker), o = row?.order;
          if (!row || !o?.posted || trade.eventAt<=o.posted || state.lastBookAt===null || at-state.lastBookAt>1000 || print.side!==o.side ||
              (o.side==='buy' ? print.price>=o.price : print.price<=o.price)) continue;
          const qty = print.lots < o.lots ? print.lots : o.lots;
          const turnover = qty*o.price/scale;
          const fee = BigInt(feeRateToMicro(Math.abs(rules.makerFee)));
          fill(row,o,qty,turnover, rules.makerFee < 0 ? -(turnover*fee/1_000_000n) : roundUp(turnover*fee,1_000_000n));
          o.lots -= qty;
          if (!o.lots) row.order = undefined;
        }
        for (const signature of batch) state.prints.set(signature,at);
        state.trades = state.trades.filter(t=>at-t.at<=minute);
      }
    }
    if (event.kind !== 'book') return delta;
    const book = parseBookSnapshot(event.book);
    const mid = book && midpoint(book);
    if (!book || !mid || book.bids[0][0]>=book.asks[0][0] || at-received>1000 ||
        (book.transport==='http' && (at-book.requestedAt>1000 || book.requestedAt>at))) {
      state.lastBookAt = null;
      for (const row of state.rows) cancel(row,'Book unavailable');
      return delta;
    }
    state.lastBookAt = at;
    state.mid = Number(mid)/1e6;
    state.firstSlot ??= book.slot;
    const window = Math.floor(at/minute)*minute;
    const changed = window !== state.window;
    if (changed) {
      if (state.bar?.at === window-minute) state.bars = [...state.bars.slice(-30),state.bar];
      else state.bars = [];
      state.bar = {at:window,high:state.mid,close:state.mid};
      state.window = window;
      state.windows++;
    } else {
      state.bar!.high = Math.max(state.bar!.high,state.mid);
      state.bar!.close = state.mid;
    }
    const cg = changed ? eightVenueReading(state.context,state.previous,at) : undefined;
    const alignment:Alignment|undefined = options?.pair && changed ? {
      experiment_id:options.experimentId, cohort_start_slot:state.firstSlot, coingecko_snapshot_id:state.snapshotId,
      window_at:window, decision_at:at, slot:book.slot,
    } : undefined;
    for (const row of state.rows) {
      const o = row.order;
      if (o && !o.posted && at>=o.due) {
        row.order = undefined;
        const key={at,reference:row.name,orderId:o.id};
        updates.push({...key,action:'arrival',scheduledAt:o.due,slot:book.slot});
        if (at-o.due<=1000) {
          if (maker(row)) {
            if (state.flowFrom<=at && at-state.lastFlow<=5000 && (o.side==='buy' ? o.price<usdToQuoteLots(book.asks[0][0]) : o.price>usdToQuoteLots(book.bids[0][0])))
              row.order = {...o,posted:at};
            updates.push({...key,action:row.order?'posted':'rejected',reason:row.order?undefined:
              state.flowFrom>at||at-state.lastFlow>5000?'Trade feed unavailable':'Post-only price crossed'});
          } else {
            const depth = visibleDepth(o.side==='buy'?book.asks:book.bids,o.price,tick,o.side,rules);
            const f = fillDisplayedDepth(depth,o.lots,scale,BigInt(feeRateToMicro(rules.takerFee)));
            updates.push({...key,action:'ack',acceptedBaseLots:String(o.lots)});
            fill(row,o,f.filled,f.turnover,f.fee);
            if(f.remaining)updates.push({...key,action:'cancelled',releasedBaseLots:String(f.remaining),reason:'IOC remainder'});
          }
        }else updates.push({...key,action:'rejected',reason:'Late arrival'});
      }
      if (!changed) continue;
      row.windows++;
      const value = net(row);
      row.peak = Math.max(row.peak,value);
      row.drawdown = Math.max(row.drawdown,row.peak-value);
      if ((state.windows-1)%state.sampleEvery===0) row.curve.push(value);
      const closing = row.position!==0n && at>=row.exitAt;
      if (maker(row)) cancel(row,'Quote refresh');
      if (row.order || (!closing && row.position!==0n && (!maker(row) || row.position >= row.parentLots))) {
        updates.push({at,reference:row.name,action:row.order?'Order pending':'Holding position',positionBaseLots:String(row.position)});
        if (alignment) decisions.push({reference:row.name,action:row.order?'Order pending':'Holding position',alignment});
        continue;
      }
      const flow = state.trades.filter(t=>t.at>at-20_000 && t.at<=at);
      const volume = flow.reduce((n,t)=>n+Math.abs(t.qty),0);
      const buyShare = volume && state.flowFrom<=at-20_000 && at-state.lastFlow<=5000 ? flow.reduce((n,t)=>n+Math.max(0,t.qty),0)/volume : undefined;
      const signal = closing ? {side:row.position>0n?'sell' as const:'buy' as const,reason:'Reduce remaining position'} :
        solCohortDecision(row.name,{at,book,mid:state.mid,bars:state.bars,cg,buyShare,
          fundingBps:at-state.settlement<=hour+5*minute ? state.hourlyBps : undefined});
      updates.push({at,reference:row.name,action:'rule evaluation',reason:signal.reason,side:signal.side,positionBaseLots:String(row.position),
        mid:state.mid,priorHigh:state.bars.length>=15?Math.max(...state.bars.slice(-15).map(b=>b.high)):null,
        bars:state.bars.length,bidDepthSharePct:bidDepthSharePct(book),buyShare:buyShare??null,
        spreadBps:(book.asks[0][0]-book.bids[0][0])/state.mid*10000,
        fundingBps:at-state.settlement<=hour+5*minute?state.hourlyBps:null,cg:cg??null,
        ...(row.name==='v2-spread-vol-circuit-breaker' && {closes:state.bars.map(b=>b.close)})});
      row.lastDecision = signal.reason;
      decisions.push({reference:row.name,action:signal.reason,...(alignment && {alignment}),...(row.name.startsWith('v1-') && cg && {
        dispersionBps:cg.dispersionBps,contextAt:cg.receivedAt,oiGrowthPct:cg.oiGrowthPct,medianFundingPct:cg.medianFundingPct})});
      if (!signal.side) { row.skips++; continue; }
      const side = signal.side, leg = closing ? 'exit' : 'entry';
      if (maker(row) && !closing && !row.parentLots) row.parentLots = usdToQuoteLots(options?.notional ?? 200_000)*scale/mid;
      const slice = maker(row) ? (row.parentLots+9n)/10n : 0n;
      const remaining = closing ? (row.position>0n?row.position:-row.position) : row.parentLots-row.position;
      const lots = maker(row) ? (slice < remaining ? slice : remaining) : closing ? (row.position>0n?row.position:-row.position) : usdToQuoteLots(options?.notional ?? 200_000)*scale/mid;
      const price = maker(row) ? restingPrice(mid,tick,side) : cappedPrice(mid,5,tick,side);
      if (!lots || price<=0n) continue;
      const id = ++state.orderId;
      row.order = {id,leg,side,price,lots,due:at+250};
      intents.push({reference:row.name,orderId:id,leg,side,price:String(price),lots:String(lots)});
      updates.push({reference:row.name,at,orderId:id,action:'intent',arrivalAt:row.order.due});
    }
    if (alignment) {
      const actions = state.rows.map(row => {
        const submitted = intents.find(i=>i.reference===row.name);
        return submitted?.leg==='entry'?'enter' as const:submitted?.leg==='exit'?'exit' as const:'hold' as const;
      });
      windows.push({...alignment,book,received_at:received,snapshot_age_ms: state.context?.status==='available'?at-state.context.receivedAt:null,
        snapshot_usable:!!cg, actions});
    }
    if (state.rows[0].curve.length >= 256) {
      for (const row of state.rows) row.curve = row.curve.filter((_,i)=>i%2===0);
      state.sampleEvery *= 2;
    }
    return delta;
  }
  function summary() {
    const missingFunding = fundingGap();
    return {lastAt:state.lastAt,lastBookAt:state.lastBookAt,bookAvailable:state.lastBookAt!==null,gaps:state.gaps,missingFunding,
      variants:state.rows.map(r=>({reference:r.name,name:r.name,position:Number(r.position)/Number(scale),fills:r.fills,skips:r.skips,closed:r.closed,
        positionValueUsd:r.position===0n?0:state.lastBookAt!==null && state.lastAt-state.lastBookAt<=1000?Number(r.position)/Number(scale)*state.mid:null,
        feesUsd:Number(r.fees)/1e6,fundingUsd:Number(r.funding)/1e6,closedNetUsd:net(r),curve:[...r.curve],lastDecision:r.lastDecision,
        windows:r.windows,tradedWindows:r.tradedWindows,drawdownUsd:r.drawdown,
        netUsd:missingFunding || (r.position!==0n && (state.lastBookAt===null || state.lastAt-state.lastBookAt>1000)) ? null :
          Number(r.cash-r.fees+r.funding)/1e6+Number(r.position)/Number(scale)*state.mid}))};
  }
  return {apply,trace:()=>updates,summary,checkpoint:()=>state};
}
function restingPrice(mid: bigint, tick: bigint, side: Side) {
  const raw = mid*(side==='buy'?19999n:20001n);
  return (side==='buy'?raw/(20000n*tick):roundUp(raw,20000n*tick))*tick;
}
