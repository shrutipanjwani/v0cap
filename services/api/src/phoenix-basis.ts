import { appendFileSync, closeSync, fsyncSync, openSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { PHOENIX_BOOK_SOURCE } from '@market-reps/execution/phoenix/tape';

export const phoenixBasisFile = 'phoenix-basis.ndjson';
const format = 'phoenix-sol-market-stats-v1';
const maxAgeMs = 1_000;
const maxPriceSlotLag = 2;
type PricePair = { slot: number; slotIndex: number; oracleSlot: number; markSlot: number; eventAt: number; mark: number; index: number };
type Observation = { kind: 'prices'; receivedAt: number } & PricePair;
export type PhoenixBasisFrame = Observation | Marker;
type Marker = { kind: 'gap' | 'end'; receivedAt: number };
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const price = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

function normalize(frame: Record<string, unknown>, symbol: string): PricePair | undefined {
  const { slot, slotIndex } = frame;
  if (!Array.isArray(frame.stats) || !integer(slot) || !integer(slotIndex)) return;
  const row = frame.stats.find(item => item?.symbol === symbol);
  if (!row) return;
  const { markPrice: mark, oraclePrice: index, markPriceSlot: markSlot, oraclePriceSlot: oracleSlot, timestamp } = row;
  if (!price(mark) || !price(index) || !integer(oracleSlot) || !integer(markSlot) || !integer(timestamp) || !timestamp) return;
  return { slot, slotIndex, oracleSlot, markSlot, eventAt: timestamp * 1_000, mark, index };
}

function connect(symbol: string, signal: AbortSignal, receive: (pair: PricePair | undefined, receivedAt: number) => void) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return resolve();
    const socket = new WebSocket(PHOENIX_BOOK_SOURCE);
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    let timeout = setTimeout(finish, 5_000);
    function finish(error?: unknown) {
      clearTimeout(timeout);
      listeners.abort();
      socket.close();
      if (error) reject(error);
      else resolve();
    }
    signal.addEventListener('abort', () => finish(), options);
    socket.addEventListener('close', () => finish(), options);
    socket.addEventListener('error', () => finish(), options);
    socket.addEventListener('open', () => socket.send(JSON.stringify({
      type: 'subscribe', subscription: { channel: 'marketStatsV2', symbols: [symbol] },
    })), options);
    socket.addEventListener('message', event => {
      const receivedAt = Date.now();
      let frame: Record<string, unknown>;
      try { frame = JSON.parse(event.data); }
      catch { finish(); return; }
      if (!frame || frame.channel === 'error' || frame.type === 'subscriptionError') { finish(); return; }
      if (frame.channel !== 'marketStatsV2') return;
      clearTimeout(timeout);
      timeout = setTimeout(finish, 5_000);
      try { receive(normalize(frame, symbol), receivedAt); }
      catch (error) { finish(error); }
    }, options);
  });
}

export async function capturePhoenixBasis(file: string, durationMs: number, external: AbortSignal, symbol = 'SOL', onFrame?: (frame: PhoenixBasisFrame) => void) {
  const handle = openSync(file, 'wx', 0o600);
  const startedAt = Date.now();
  const signal = AbortSignal.any([external, AbortSignal.timeout(durationMs)]);
  const write = (row: Observation | Marker | { kind: 'header'; format: string; source: string; startedAt: number; symbol?: string }) => {
    appendFileSync(handle, JSON.stringify(row) + '\n');
    if (row.kind !== 'header') onFrame?.(row);
  };
  let frames = 0;
  let last: PricePair | undefined;
  let gapped = false;
  function gap(receivedAt: number) {
    if (!gapped) write({ kind: 'gap', receivedAt });
    gapped = true;
  }
  try {
    write({ kind: 'header', format, source: PHOENIX_BOOK_SOURCE, startedAt, ...(symbol !== 'SOL' && { symbol }) });
    while (!signal.aborted) {
      await connect(symbol, signal, (pair, receivedAt) => {
        if (!pair || (last && (pair.slot < last.slot || (pair.slot === last.slot && pair.slotIndex <= last.slotIndex) ||
            pair.eventAt < last.eventAt || pair.markSlot < last.markSlot || pair.oracleSlot < last.oracleSlot))) return gap(receivedAt);
        write({ kind: 'prices', receivedAt, ...pair });
        last = pair;
        gapped = false;
        frames++;
      });
      if (signal.aborted) break;
      gap(Date.now());
      await delay(500, undefined, { signal }).catch(error => { if (!signal.aborted) throw error; });
    }
    write({ kind: 'end', receivedAt: Date.now() });
    fsyncSync(handle);
    return frames;
  } finally { closeSync(handle); }
}

export async function loadPhoenixBasis(file: string, symbol = 'SOL') {
  let raw: string;
  try { raw = await readFile(file, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  const [header, ...rows] = raw.trimEnd().split('\n').map(line => JSON.parse(line));
  const end = rows.pop() as Marker | undefined;
  if (header?.kind !== 'header' || (header.symbol ?? 'SOL') !== symbol || header.format !== format || header.source !== PHOENIX_BOOK_SOURCE ||
      !integer(header.startedAt) || end?.kind !== 'end' || !integer(end.receivedAt) || end.receivedAt < header.startedAt) {
    throw new Error('Phoenix basis tape is incomplete.');
  }
  let previousAt = header.startedAt;
  let previous: Observation | undefined;
  for (const row of rows as (Observation | Marker)[]) {
    if (!integer(row.receivedAt) || row.receivedAt < previousAt || row.receivedAt > end.receivedAt || (row.kind !== 'gap' && row.kind !== 'prices')) {
      throw new Error('Invalid Phoenix basis observation.');
    }
    previousAt = row.receivedAt;
    if (row.kind === 'prices') {
      if (!price(row.mark) || !price(row.index) || !integer(row.slot) || !integer(row.slotIndex) ||
          !integer(row.eventAt) || !row.eventAt || !integer(row.markSlot) || !integer(row.oracleSlot) ||
          (previous && (row.slot < previous.slot || (row.slot === previous.slot && row.slotIndex <= previous.slotIndex) ||
            row.eventAt < previous.eventAt || row.markSlot < previous.markSlot || row.oracleSlot < previous.oracleSlot))) {
        throw new Error('Invalid Phoenix basis price pair.');
      }
      previous = row;
    }
  }
  const frames = rows.filter(row => row.kind === 'prices').length;
  function at(asOf: number) {
    if (asOf > end!.receivedAt) return;
    return basisAt(rows, asOf);
  }
  return { raw, frames, startedAt: header.startedAt as number, at };
}

export function basisAt(rows: readonly PhoenixBasisFrame[], asOf: number) {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (rows[mid].receivedAt < asOf) low = mid + 1;
    else high = mid;
  }
  const row = rows[low - 1];

  if (!row || row.kind !== 'prices' || row.receivedAt >= asOf || asOf - row.receivedAt > maxAgeMs ||
    row.eventAt > row.receivedAt || asOf - row.eventAt >= maxAgeMs + 1_000 ||
    row.markSlot > row.slot || row.oracleSlot > row.slot ||
    row.slot - row.markSlot > maxPriceSlotLag || row.slot - row.oracleSlot > maxPriceSlotLag) return;
  return row;
}
