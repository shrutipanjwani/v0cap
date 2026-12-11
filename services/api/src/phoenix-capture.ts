import { appendFileSync, closeSync, fsyncSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { BOOK_TAPE_FORMAT, BOOK_TAPE_MARKET, PHOENIX_BOOK_SNAPSHOT, PHOENIX_BOOK_SOURCE, PHOENIX_HTTP_MAX_ROUND_TRIP_MS, cursorRegressed, parseBookSnapshot } from './book-tape.ts';
import type { BookSnapshot, TapeEndReason, TapeEvent, TapeGapReason, TapeHeader, TapePayload } from './book-tape.ts';
import { recordLiveFills } from './phoenix-live-fills.ts';
import type { PhoenixLiveFillFrame } from './phoenix-live-fills.ts';

const bookTimeoutMs = 5_000;
const maxTapeBytes = 64 * 1024 * 1024;
const supplementAfterMs = 350;
const snapshotIntervalMs = 225;

function receiveBooks(signal: AbortSignal, onBook: (book: BookSnapshot, receivedAt: number) => TapeGapReason | undefined, fills?: ReturnType<typeof recordLiveFills>) {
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
      fills?.disconnected();
    }

    function finish(reason: TapeGapReason | 'stopped') {
      closeConnection();
      resolveConnection(reason);
    }

    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({ type: 'subscribe', subscription: { channel: 'l2Book', coin: BOOK_TAPE_MARKET } }));
      if (fills) socket.send(JSON.stringify({ type: 'subscribe', subscription: { channel: 'fills', marketSymbol: BOOK_TAPE_MARKET } }));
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

      try { if (fills?.frame(message, receivedAt)) return; }
      catch (error) { closeConnection(); reject(error); return; }

      if (message.type === 'subscriptionError' || message.channel === 'error' ||
          (message.channel === 'subscriptionStatus' && message.status === 'unsubscribed')) {
        finish('subscription-rejected');
        return;
      }
      if (message.channel !== 'l2Book') return;
      const book = parseBookSnapshot(message);
      if (message.coin !== BOOK_TAPE_MARKET || message.bypassExecutionBand === true || !book || book.transport) {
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

async function supplementBooks(signal: AbortSignal, bookAge: () => number, onBook: (book: BookSnapshot, receivedAt: number) => void) {
  let nextRequest = 0;
  while (!signal.aborted) {
    const wait = Math.max(1, supplementAfterMs - bookAge(), nextRequest - performance.now());
    try {
      await delay(wait, undefined, { signal });
    } catch (error) {
      if (signal.aborted) return;
      throw error;
    }
    if (signal.aborted || bookAge() < supplementAfterMs) continue;
    const requestedAt = Date.now();
    nextRequest = performance.now() + snapshotIntervalMs;
    let snapshot: BookSnapshot | undefined;
    try {
      const response = await fetch(PHOENIX_BOOK_SNAPSHOT, {
        cache: 'no-store', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(PHOENIX_HTTP_MAX_ROUND_TRIP_MS)]),
      });
      if (response.status === 429 || response.status >= 500) nextRequest = performance.now() + 2_000;
      if (!response.ok || Number(response.headers.get('age')) > 0) continue;
      const value = await response.json();
      if (value?.symbol !== BOOK_TAPE_MARKET || value.bypassExecutionBand === true) continue;
      snapshot = parseBookSnapshot({ ...value, transport: 'http', requestedAt, timestamp: null, slotIndex: null });
    } catch {
      continue;
    }
    const receivedAt = Date.now();
    if (snapshot && !signal.aborted && receivedAt > requestedAt && receivedAt - requestedAt <= PHOENIX_HTTP_MAX_ROUND_TRIP_MS) onBook(snapshot, receivedAt);
  }
}

export async function capturePhoenixTape(path: string, durationMs: number, externalSignal?: AbortSignal, dense = false,
  liveFillsPath?: string, observer?: { book: (event: TapeEvent) => void; fills: (event: PhoenixLiveFillFrame) => void }) {
  mkdirSync(dirname(path), { recursive: true });
  const file = openSync(path, 'wx', 0o600);
  const startedAt = Date.now();
  const started = performance.now();
  const stop = new AbortController();
  const timeout = AbortSignal.timeout(durationMs);
  const signal = AbortSignal.any(externalSignal ? [stop.signal, timeout, externalSignal] : [stop.signal, timeout]);
  let endReason: TapeEndReason = 'duration';
  let bytes = 0;
  let sequence = 0;
  let gapOpen = false;
  let lastBook: BookSnapshot | undefined;
  let lastSocketBook: BookSnapshot | undefined;
  let lastBookAt = started;
  let lastBookOffsetMs: number | null = null;

  function interrupt() {
    endReason = 'interrupted';
    stop.abort();
  }

  const header: TapeHeader = {
    kind: 'header', format: BOOK_TAPE_FORMAT, source: PHOENIX_BOOK_SOURCE, symbol: BOOK_TAPE_MARKET,
    startedAt, durationMs, bookTimeoutMs, ...(dense ? { snapshotSource: PHOENIX_BOOK_SNAPSHOT } : {}),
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
    observer?.book(event);
    sequence++;
    bytes += lineBytes;
    if (event.kind === 'book') lastBookOffsetMs = offsetMs;
    return true;
  }

  function recordBook(book: BookSnapshot, receivedAt: number) {
    if (cursorRegressed(book, lastBook)) return;
    if (dense && lastBook?.slot === book.slot && lastBook.slotIndex === book.slotIndex) return;
    if (write({ kind: 'book', ...book }, receivedAt)) {
      lastBook = book;
      lastBookAt = performance.now();
      gapOpen = false;
    }
  }

  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  let snapshotWork: Promise<{ error: unknown } | void> | undefined;
  let liveFills: ReturnType<typeof recordLiveFills> | undefined;
  try {
    if (liveFillsPath) liveFills = recordLiveFills(liveFillsPath, observer?.fills);
    const line = `${JSON.stringify(header)}\n`;
    appendFileSync(file, line);
    bytes = Buffer.byteLength(line);
    if (dense) snapshotWork = supplementBooks(signal, () => performance.now() - lastBookAt, recordBook).catch(error => {
      stop.abort();
      return { error };
    });

    while (!signal.aborted) {
      const reason = await receiveBooks(signal, (book, receivedAt) => {
        if (cursorRegressed(book, lastSocketBook)) return 'cursor-regressed';
        lastSocketBook = book;
        recordBook(book, receivedAt);
      }, liveFills);
      if (reason === 'stopped' || signal.aborted) break;
      if (!gapOpen && (!dense || performance.now() - lastBookAt > bookTimeoutMs)) {
        if (!write({ kind: 'gap', reason, lastBookOffsetMs })) break;
        gapOpen = true;
      }
      if (reason === 'subscription-rejected' && !dense) {
        endReason = reason;
        break;
      }
      try {
        await delay(1_000, undefined, { signal });
      } catch (error) {
        if (!signal.aborted) throw error;
      }
    }

    const failedSnapshot = await snapshotWork;
    if (failedSnapshot) throw failedSnapshot.error;
    if (externalSignal?.aborted && endReason === 'duration') endReason = 'interrupted';
    write({ kind: 'end', reason: endReason });
    fsyncSync(file);
  } finally {
    stop.abort();
    await snapshotWork;
    process.off('SIGTERM', interrupt);
    process.off('SIGINT', interrupt);
    closeSync(file);
    liveFills?.close();
  }
}
