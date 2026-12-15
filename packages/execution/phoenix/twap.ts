import { DatabaseSync } from 'node:sqlite';
import { feeRateToMicro } from '@ellipsis-labs/rise';
import { document } from '../artifacts.ts';
import { sha256 } from '../order-evidence.ts';
import { fillDisplayedDepth, midpoint, refreshDisplayedDepth, visibleDepth } from './displayed-fill.ts';
import { parseBookSnapshot, type BookSnapshot } from './market.ts';
import { priceForSize } from './price-for-size.ts';

export type ExecutionFrame = { at: number; book: BookSnapshot | null };
export type PaperParent = {
  market: string; signalHash: string; tapeHash: string; start: number; deadline: number; latencyMs: number;
  side: 'buy' | 'sell'; quantityLots: string; capQuoteLots: string; slices: number; bookMaxAgeMs: number;
  tickSize: number; baseLotsDecimals: number; takerFee: number;
};
type Levels = [string, string][];
type Cursor = { frame: number; published: Levels; available: Levels };
type Slice = { index: number; decisionAt: number; arrivalAt: number; requestedLots: string; filledLots: string;
  turnoverAtoms: string; feeAtoms: string; decisionAgeMs: number | null; arrivalAgeMs: number | null; slot: number | null;
  signalPriceUsd: number | null; coveredAtDecision: string | null; reason: string;
  levels: { price: number; displayedLots: string; availableLots: string; usedLots: string }[] };

function encode(map: Map<bigint, bigint>): Levels {
  return [...map].map(([price, size]) => [String(price), String(size)]);
}
function decode(levels: Levels) { return new Map(levels.map(([p, q]) => [BigInt(p), BigInt(q)])); }

/** Executes TWAP slices using a shared depth cursor for recorded and continuous paper runs. */
export function paperTwapExecution(terms:PaperParent,frames:readonly ExecutionFrame[]) {
  const {start,deadline,slices,latencyMs,bookMaxAgeMs,side}=terms;
  const quantity=BigInt(terms.quantityLots),cap=BigInt(terms.capQuoteLots),scale=10n**BigInt(terms.baseLotsDecimals);
  const tick=BigInt(terms.tickSize)*scale;
  function execute(index: number, cursor: Cursor) {
    let published = decode(cursor.published);
    let available = decode(cursor.available);
    let frame = cursor.frame;
    function advance(at: number) {
      while (frame + 1 < frames.length && frames[frame + 1].at <= at) {
        const { book } = frames[++frame];
        const levels = side === 'buy' ? book?.asks : book?.bids;
        const valid = book?.asks.length && book.bids.length && book.bids[0][0] < book.asks[0][0];
        const current = valid && levels ? visibleDepth(levels, cap, tick, side, terms) : new Map<bigint,bigint>();
        available = refreshDisplayedDepth(published, current, available);
        published = current;
      }
      const row = frames[frame];
      const age = row ? at - row.at : null;
      const book = row?.book;
      return { age, book: age !== null && age <= bookMaxAgeMs && book?.asks.length && book.bids.length &&
        book.bids[0][0] < book.asks[0][0] ? book : null };
    }
    const decisionAt = start + Math.floor((deadline - start) * index / slices);
    const arrivalAt = decisionAt + latencyMs;
    const count = BigInt(slices);
    const requested = quantity / count + (BigInt(index) < quantity % count ? 1n : 0n);
    const decision = advance(decisionAt);
    const indicated = priceForSize(decision.book ?? undefined, side, requested, terms, cap);
    const arrival = advance(arrivalAt);
    const before = new Map(available);
    const fill = decision.book && arrival.book ? fillDisplayedDepth(available, requested, scale, BigInt(feeRateToMicro(terms.takerFee))) :
      { filled: 0n, turnover: 0n, fee: 0n };
    const result: Slice = { index, decisionAt, arrivalAt, requestedLots: String(requested), filledLots: String(fill.filled),
      turnoverAtoms: String(fill.turnover), feeAtoms: String(fill.fee), decisionAgeMs: decision.age, arrivalAgeMs: arrival.age,
      slot: arrival.book?.slot ?? null, signalPriceUsd: indicated?.vwapUsd ?? null, coveredAtDecision: indicated?.coveredLots ?? null,
      reason: !decision.book ? 'No fresh decision book' : !arrival.book ? 'No fresh arrival book' : fill.filled === requested ? 'Filled' :
        fill.filled ? 'Partial at price cap' : 'No available depth inside cap',
      levels: arrival.book ? [...before].map(([p,q]) => ({ price: Number(p) / 1e6, displayedLots: String(published.get(p) ?? 0n),
        availableLots: String(q), usedLots: String(q - available.get(p)!) })) : [] };
    return {result,cursor:{frame,available:encode(available),published:encode(published)}};
  }
  function benchmark(at: number) {
    const row = frames.filter(frame => frame.at <= at).at(-1);
    const book = row?.book;
    return row && book?.asks.length && book.bids.length && book.bids[0][0] < book.asks[0][0] && at - row.at <= bookMaxAgeMs ? midpoint(book) ?? null : null;
  }
  function report(runId:string,ledger:Slice[]) {
    const filled = ledger.reduce((sum,row) => sum + BigInt(row.filledLots), 0n);
    const turnover = ledger.reduce((sum,row) => sum + BigInt(row.turnoverAtoms), 0n);
    const fees = ledger.reduce((sum,row) => sum + BigInt(row.feeAtoms), 0n);
    const remaining = quantity - filled;
    const first = benchmark(start);
    const last = benchmark(deadline);
    const complete = ledger.length === slices;
    const shortfall = complete && first !== null && (remaining === 0n || last !== null) ?
      (side === 'buy' ? 1 : -1) * Number(turnover * scale + remaining * (last ?? 0n) - quantity * first) / Number(scale) / 1e6 + Number(fees) / 1e6 : null;
    return { runId, complete, terms, ledger, ledgerHash: sha256(document(ledger)), filledLots: String(filled), remainingLots: String(remaining),
      vwapUsd: filled ? Number(turnover * scale) / Number(filled) / 1e6 : null, feesUsd: Number(fees) / 1e6,
      startMidUsd: first === null ? null : Number(first) / 1e6, deadlineMidUsd: complete && last !== null ? Number(last) / 1e6 : null,
      shortfallUsd: shortfall };
  }
  return {execute,report};
}

export function openPaperTwap(path: string, parent: PaperParent, input: readonly ExecutionFrame[], throughAt: number) {
  const terms = structuredClone(parent);
  const frames = structuredClone(input);
  const { start, deadline, slices, latencyMs, bookMaxAgeMs, side } = terms;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(deadline) || start <= 0 || deadline <= start ||
      !Number.isSafeInteger(throughAt) || throughAt < deadline || !Number.isSafeInteger(slices) || slices < 1 || slices > 1000 ||
      !Number.isSafeInteger(latencyMs) || latencyMs < 0 || latencyMs > (deadline - start) / slices ||
      !Number.isSafeInteger(bookMaxAgeMs) || bookMaxAgeMs <= 0 || !['buy','sell'].includes(side) ||
      !/^[1-9]\d{0,18}$/.test(terms.quantityLots) || !/^[1-9]\d{0,18}$/.test(terms.capQuoteLots) ||
      !Number.isSafeInteger(terms.tickSize) || terms.tickSize < 1 || !Number.isInteger(terms.baseLotsDecimals) ||
      terms.baseLotsDecimals < 0 || terms.baseLotsDecimals > 6 || !Number.isFinite(terms.takerFee) ||
      terms.takerFee < 0 || terms.takerFee >= 1 || !terms.market || !terms.signalHash || !terms.tapeHash)
    throw new Error('Invalid locked paper execution terms or incomplete deadline coverage.');
  const quantity = BigInt(terms.quantityLots);
  const cap = BigInt(terms.capQuoteLots);
  const scale = 10n ** BigInt(terms.baseLotsDecimals);
  const tick = BigInt(terms.tickSize) * scale;
  if (quantity < BigInt(slices) || cap % tick) throw new Error('Order size or price is incompatible with the market lot or tick.');
  for (const [i, row] of frames.entries()) {
    if (!Number.isSafeInteger(row.at) || row.at <= 0 || row.at > throughAt || (i && row.at < frames[i - 1].at) ||
        (row.book !== null && !parseBookSnapshot({ ...row.book }))) throw new Error('Invalid ordered Phoenix book tape.');
  }
  const runId = sha256(document({ protocol: 'phoenix-paper-twap-v1', terms, framesHash: sha256(document(frames)), throughAt }));
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS paper_slices (run TEXT NOT NULL, idx INTEGER NOT NULL, result TEXT NOT NULL, cursor TEXT NOT NULL, PRIMARY KEY(run,idx)) STRICT');
    const latest = db.prepare('SELECT idx,cursor FROM paper_slices WHERE run=? ORDER BY idx DESC LIMIT 1');
    const read = db.prepare('SELECT result FROM paper_slices WHERE run=? ORDER BY idx');
    const insert = db.prepare('INSERT INTO paper_slices VALUES(?,?,?,?)');
    const scheduler=paperTwapExecution(terms,frames);
    function next() {
      db.exec('BEGIN IMMEDIATE');
      try {
        const row = latest.get(runId);
        const index = row ? Number(row.idx) + 1 : 0;
        const step = index < slices ? scheduler.execute(index,row ? JSON.parse(String(row.cursor)) : {frame:-1,published:[],available:[]}) : null;
        if(step)insert.run(runId,index,document(step.result),document(step.cursor));
        db.exec('COMMIT');
        return step?.result??null;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    }
    return { runId, next, report:()=>scheduler.report(runId,read.all(runId).map(row=>JSON.parse(String(row.result)) as Slice)), close: () => db.close() };
  } catch (error) { db.close(); throw error; }
}
