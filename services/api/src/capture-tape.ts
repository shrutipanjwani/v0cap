import { appendFileSync, closeSync, fsyncSync, mkdirSync, openSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { BOOK_TAPE_FORMAT, BOOK_TAPE_MARKET, PHOENIX_BOOK_SOURCE, cursorRegressed, parseBookSnapshot, readBookTape } from './book-tape.ts';
import type { BookSnapshot, TapeEndReason, TapeEvent, TapeGapReason, TapeHeader, TapePayload } from './book-tape.ts';

const bookTimeoutMs = 5_000;
const maxTapeBytes = 64 * 1024 * 1024;

function receiveBooks(signal: AbortSignal, onBook: (book: BookSnapshot, receivedAt: number) => TapeGapReason | undefined) {
  return new Promise<TapeGapReason | 'stopped'>((resolveConnection, reject) => {
    if (signal.aborted) {
      resolveConnection('stopped');
      return;
    }

    const socket = new WebSocket(PHOENIX_BOOK_SOURCE);
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    let timeout = setTimeout(() => finish('book-timeout'), bookTimeoutMs);

    function closeConnection() {
      listeners.abort();
      clearTimeout(timeout);
      socket.close();
    }

    function finish(reason: TapeGapReason | 'stopped') {
      closeConnection();
      resolveConnection(reason);
    }

    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({ type: 'subscribe', subscription: { channel: 'l2Book', coin: BOOK_TAPE_MARKET } }));
    }, options);
    socket.addEventListener('close', () => finish('socket-closed'), options);
    socket.addEventListener('error', () => finish('socket-error'), options);
    signal.addEventListener('abort', () => finish('stopped'), options);
    socket.addEventListener('message', event => {
      const receivedAt = Date.now();
      let message: Record<string, unknown>;
      try {
        if (typeof event.data !== 'string') throw new Error('Expected a JSON message.');
        message = JSON.parse(event.data);
        if (message === null || typeof message !== 'object' || Array.isArray(message)) throw new Error('Expected a JSON object.');
      } catch {
        finish('invalid-book');
        return;
      }

      if (message.type === 'subscriptionError' || message.channel === 'error' ||
          (message.channel === 'subscriptionStatus' && message.status === 'unsubscribed')) {
        finish('subscription-rejected');
        return;
      }
      if (message.channel !== 'l2Book') return;
      const book = parseBookSnapshot(message);
      if (message.coin !== BOOK_TAPE_MARKET || message.bypassExecutionBand === true || !book) {
        finish('invalid-book');
        return;
      }

      try {
        const gap = onBook(book, receivedAt);
        if (listeners.signal.aborted) return;
        if (gap) {
          finish(gap);
          return;
        }
        clearTimeout(timeout);
        timeout = setTimeout(() => finish('book-timeout'), bookTimeoutMs);
      } catch (error) {
        closeConnection();
        reject(error);
      }
    }, options);
  });
}

async function captureTape(path: string, durationMs: number) {
  mkdirSync(dirname(path), { recursive: true });
  const file = openSync(path, 'wx', 0o600);
  const startedAt = Date.now();
  const started = performance.now();
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(durationMs)]);
  let endReason: TapeEndReason = 'duration';
  let bytes = 0;
  let sequence = 0;
  let gapOpen = false;
  let lastBook: BookSnapshot | undefined;
  let lastBookOffsetMs: number | null = null;

  function interrupt() {
    endReason = 'interrupted';
    stop.abort();
  }

  const header: TapeHeader = {
    kind: 'header', format: BOOK_TAPE_FORMAT, source: PHOENIX_BOOK_SOURCE, symbol: BOOK_TAPE_MARKET,
    startedAt, durationMs, bookTimeoutMs,
  };

  function write(payload: TapePayload, receivedAt = Date.now()) {
    const offsetMs = Math.floor(performance.now() - started);
    const event: TapeEvent = { ...payload, sequence: sequence + 1, offsetMs, receivedAt };
    const line = `${JSON.stringify(event)}\n`;
    const lineBytes = Buffer.byteLength(line);
    if (payload.kind !== 'end' && bytes + lineBytes > maxTapeBytes) {
      endReason = 'size-limit';
      stop.abort();
      return false;
    }
    appendFileSync(file, line);
    sequence++;
    bytes += lineBytes;
    if (event.kind === 'book') lastBookOffsetMs = offsetMs;
    return true;
  }

  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    const line = `${JSON.stringify(header)}\n`;
    appendFileSync(file, line);
    bytes = Buffer.byteLength(line);

    while (!signal.aborted) {
      const reason = await receiveBooks(signal, (book, receivedAt) => {
        if (cursorRegressed(book, lastBook)) return 'cursor-regressed';
        if (write({ kind: 'book', ...book }, receivedAt)) {
          lastBook = book;
          gapOpen = false;
        }
      });
      if (reason === 'stopped' || signal.aborted) break;
      if (!gapOpen) {
        if (!write({ kind: 'gap', reason, lastBookOffsetMs })) break;
        gapOpen = true;
      }
      if (reason === 'subscription-rejected') {
        endReason = reason;
        break;
      }
      try {
        await delay(1_000, undefined, { signal });
      } catch (error) {
        if (!signal.aborted) throw error;
      }
    }

    write({ kind: 'end', reason: endReason });
    fsyncSync(file);
  } finally {
    process.off('SIGTERM', interrupt);
    process.off('SIGINT', interrupt);
    closeSync(file);
  }
}

async function inspectTape(path: string) {
  let header: TapeHeader | undefined;
  let endReason: TapeEndReason | undefined;
  let elapsedMs = 0;
  let bookCount = 0;
  let firstSlot: number | undefined;
  let lastSlot: number | undefined;
  const gaps: { reason: TapeGapReason; lastBookOffsetMs: number | null; detectedAtMs: number; resumedAtMs: number | null }[] = [];
  for await (const record of readBookTape(path)) {
    if (record.kind === 'header') header = record;
    if (record.kind === 'gap') {
      gaps.push({ reason: record.reason, lastBookOffsetMs: record.lastBookOffsetMs, detectedAtMs: record.offsetMs, resumedAtMs: null });
    }
    if (record.kind === 'book') {
      bookCount++;
      firstSlot ??= record.slot;
      lastSlot = record.slot;
      const gap = gaps.at(-1);
      if (gap && gap.resumedAtMs === null) gap.resumedAtMs = record.offsetMs;
    }
    if (record.kind === 'end') {
      endReason = record.reason;
      elapsedMs = record.offsetMs;
    }
  }

  console.log(JSON.stringify({ path, symbol: header?.symbol, source: header?.source, elapsedMs, bookCount, firstSlot, lastSlot, gaps, endReason }, null, 2));
  if (bookCount === 0 || endReason === 'subscription-rejected') process.exitCode = 1;
}

const [first, second, third] = process.argv.slice(2);
const inspect = first === '--inspect';
const output = inspect ? second : first;
const duration = second === undefined ? 60 : Number(second);

if (!output || output.startsWith('--') || third !== undefined ||
    (!inspect && (!Number.isSafeInteger(duration) || duration < 1 || duration > 900))) {
  console.error('Usage: npm run capture:tape -- <file.ndjson> [seconds, 1-900] or npm run inspect:tape -- <file.ndjson>');
  process.exitCode = 1;
} else {
  try {
    const path = resolve(process.env.INIT_CWD || process.cwd(), output);
    if (!inspect) await captureTape(path, duration * 1_000);
    await inspectTape(path);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
