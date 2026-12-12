import { appendFileSync, closeSync, fsyncSync, openSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { document } from '../artifacts.ts';
import { createOrderedLoop } from '../event-loop.ts';
import type { EventPacket } from '../event-loop.ts';
import { sha256 } from '../order-evidence.ts';
import { readBookTape } from './book-tape.ts';
import type { TapeEvent } from './book-tape.ts';
import { capturePhoenixTape } from './capture.ts';
import { loadPhoenixLiveFills } from './live-fills.ts';
import type { PhoenixLiveFillFrame } from './live-fills.ts';

type MarketPacket = { kind: 'book'; frame: TapeEvent } | { kind: 'fill'; frame: PhoenixLiveFillFrame } | { kind: 'timer' };
const file = 'market-events.ndjson';
const protocol = 'v0cap-phoenix-market-stream-v1';

export async function captureOrderedPhoenixMarket(folder: string, symbol: string, durationMs: number, signal: AbortSignal) {
  const handle = openSync(join(folder, file), 'wx', 0o600);
  const startedAt = Date.now();
  const loop = createOrderedLoop<MarketPacket, void>(startedAt, packet => appendFileSync(handle, document(packet)));
  appendFileSync(handle, document({ protocol, symbol, startedAt }));
  function record(event: MarketPacket, at: number) { loop.ingest(loop.next(event, at)); }
  const stop = new AbortController();
  let failure: unknown;
  const timer = setInterval(() => {
    try { record({ kind: 'timer' }, Date.now()); }
    catch (error) { failure = error; stop.abort(); }
  }, 250);
  try {
    await capturePhoenixTape(join(folder, 'phoenix.ndjson'), durationMs, AbortSignal.any([signal, stop.signal]), true,
      join(folder, 'phoenix-live-fills.ndjson'), {
        book: frame => record({ kind: 'book', frame }, frame.receivedAt),
        fills: frame => record({ kind: 'fill', frame }, frame.receivedAt),
      }, symbol);
    if (failure) throw failure;
    fsyncSync(handle);
  } finally {
    clearInterval(timer);
    closeSync(handle);
  }
}

export async function readOrderedPhoenixMarket(folder: string, symbol: string, onPacket?: (packet: EventPacket<MarketPacket>) => void) {
  const raw = await readFile(join(folder, file), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (raw === undefined) return;
  const [first, ...lines] = raw.trimEnd().split('\n');
  const header = JSON.parse(first) as { protocol: string; symbol: string; startedAt: number };
  if (header.protocol !== protocol || header.symbol !== symbol || !Number.isSafeInteger(header.startedAt) || header.startedAt <= 0) {
    throw new Error('Invalid ordered Phoenix market stream.');
  }
  const tape = readBookTape(join(folder, 'phoenix.ndjson'), symbol);
  const live = await loadPhoenixLiveFills(join(folder, 'phoenix-live-fills.ndjson'), symbol);
  const bookHeader = await tape.next();
  if (bookHeader.done || bookHeader.value.kind !== 'header' || !live) throw new Error('The ordered Phoenix stream is missing its venue tapes.');
  const books = [];
  let fillIndex = 0;
  let timers = 0;
  let bookEnded = false;
  let fillsEnded = false;
  const loop = createOrderedLoop<MarketPacket, void>(header.startedAt, ({ event, receivedAt }) => {
    if (event.kind === 'timer') { timers++; return; }
    if (event.kind !== 'book' && event.kind !== 'fill') throw new Error('Unknown Phoenix market packet.');
    if (event.frame.receivedAt > receivedAt) throw new Error('A Phoenix market packet precedes receipt of its venue frame.');
    if (event.kind === 'book') {
      if (bookEnded) throw new Error('Phoenix book packet follows the end of the book tape.');
      bookEnded = event.frame.kind === 'end';
    } else {
      if (fillsEnded) throw new Error('Phoenix fill packet follows the end of the fill tape.');
      const expected = live.frames[fillIndex++] ?? { kind: 'end', receivedAt: live.endAt };
      if (document(event.frame) !== document(expected)) throw new Error('Ordered packets differ from the Phoenix fill tape.');
      fillsEnded = event.frame.kind === 'end';
    }
  });
  try {
    for (const line of lines) {
      const packet = JSON.parse(line) as EventPacket<MarketPacket>;
      loop.ingest(packet);
      onPacket?.(packet);
      if (packet.event.kind !== 'book') continue;
      const next = await tape.next();
      if (next.done || document(next.value) !== document(packet.event.frame)) throw new Error('Ordered packets differ from the Phoenix book tape.');
      books.push(next.value);
    }
    if (!bookEnded || !fillsEnded || !timers || !(await tape.next()).done) throw new Error('The ordered Phoenix stream is incomplete.');
    return { header: bookHeader.value, books, live, sha256: sha256(raw) };
  } finally { await tape.return(undefined); }
}
