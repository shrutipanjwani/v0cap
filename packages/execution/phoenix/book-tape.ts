import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { isPhoenixSymbol, parseBookSnapshot } from './market.ts';
import type { BookSnapshot } from './market.ts';

export { parseBookSnapshot };
export type { BookSnapshot };

export const PHOENIX_BOOK_SOURCE = 'wss://perp-api.phoenix.trade/v1/ws';
export const phoenixBookSnapshot = (symbol: string) => 'https://perp-api.phoenix.trade/v1/view/orderbook/' + encodeURIComponent(symbol) + '?bypassExecutionBand=false';
export const PHOENIX_HTTP_MAX_ROUND_TRIP_MS = 650;
export const BOOK_TAPE_FORMAT = 'phoenix-l2-v1';
export const BOOK_TAPE_MARKET = 'SOL';
export const PHOENIX_BOOK_SNAPSHOT = phoenixBookSnapshot(BOOK_TAPE_MARKET);

const gapReasons = ['socket-closed', 'socket-error', 'book-timeout', 'invalid-book', 'cursor-regressed', 'subscription-rejected'] as const;
const endReasons = ['duration', 'interrupted', 'size-limit', 'subscription-rejected'] as const;

export type TapeGapReason = (typeof gapReasons)[number];
export type TapeEndReason = (typeof endReasons)[number];

export type TapeHeader = {
  kind: 'header';
  format: typeof BOOK_TAPE_FORMAT;
  source: typeof PHOENIX_BOOK_SOURCE;
  symbol: string;
  startedAt: number;
  durationMs: number;
  bookTimeoutMs: number;
  snapshotSource?: typeof PHOENIX_BOOK_SNAPSHOT;
};

export type TapePayload =
  | ({ kind: 'book' } & BookSnapshot)
  | { kind: 'gap'; reason: TapeGapReason; lastBookOffsetMs: number | null }
  | { kind: 'end'; reason: TapeEndReason };

export type TapeEvent = TapePayload & { sequence: number; offsetMs: number; receivedAt: number };

function isInteger(value: unknown, minimum = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;
}

export function cursorRegressed(book: BookSnapshot, previous: BookSnapshot | undefined) {
  if (!previous || book.slot > previous.slot) return false;
  return book.slot < previous.slot || book.slotIndex === null || previous.slotIndex === null || book.slotIndex < previous.slotIndex;
}

export async function* readBookTape(path: string, expectedSymbol = BOOK_TAPE_MARKET): AsyncGenerator<TapeHeader | TapeEvent> {
  const input = createReadStream(path);
  const lines = createInterface({ input, crlfDelay: Infinity });
  let lineNumber = 0;
  let offset = 0;
  let finished = false;
  let lastBook: BookSnapshot | undefined;
  let lastBookOffset: number | null = null;
  let gapOpen = false;
  let allowsHttp = false;

  try {
    for await (const line of lines) {
      lineNumber++;
      const row = JSON.parse(line) as Record<string, unknown>;
      if (row === null || typeof row !== 'object' || finished) throw new Error('Unexpected tape record.');
      if (lineNumber === 1) {
        const { kind, format, source, symbol, startedAt, durationMs, bookTimeoutMs, snapshotSource } = row;
        if (kind !== 'header' || format !== BOOK_TAPE_FORMAT || source !== PHOENIX_BOOK_SOURCE || !isPhoenixSymbol(symbol) || symbol !== expectedSymbol ||
            !isInteger(startedAt, 1) || !isInteger(durationMs, 1) || !isInteger(bookTimeoutMs, 1) ||
            (snapshotSource !== undefined && snapshotSource !== phoenixBookSnapshot(symbol))) throw new Error('Invalid tape header.');
        allowsHttp = snapshotSource !== undefined;
        yield { kind, format, source, symbol, startedAt, durationMs, bookTimeoutMs, ...(snapshotSource ? { snapshotSource } : {}) };
        continue;
      }

      const { sequence, offsetMs, receivedAt, kind } = row;
      if (sequence !== lineNumber - 1 || !isInteger(offsetMs, offset) || !isInteger(receivedAt, 1)) {
        throw new Error('Tape records are out of arrival order.');
      }
      offset = offsetMs;
      const timing = { sequence, offsetMs, receivedAt };
      if (kind === 'book') {
        const book = parseBookSnapshot(row);
        if (!book || cursorRegressed(book, lastBook) || (book.transport === 'http' &&
            (!allowsHttp || receivedAt - book.requestedAt <= 0 || receivedAt - book.requestedAt > PHOENIX_HTTP_MAX_ROUND_TRIP_MS))) {
          throw new Error('Invalid Phoenix book in tape.');
        }
        lastBook = book;
        lastBookOffset = offsetMs;
        gapOpen = false;
        yield { kind, ...timing, ...book };
      } else if (kind === 'gap') {
        const reason = gapReasons.find(reason => reason === row.reason);
        if (!reason || gapOpen || row.lastBookOffsetMs !== lastBookOffset) throw new Error('Invalid gap in tape.');
        gapOpen = true;
        yield { kind, ...timing, reason, lastBookOffsetMs: lastBookOffset };
      } else if (kind === 'end') {
        const reason = endReasons.find(reason => reason === row.reason);
        if (!reason) throw new Error('Invalid tape ending.');
        finished = true;
        yield { kind, ...timing, reason };
      } else {
        throw new Error('Unknown tape record.');
      }
    }
    if (!finished) throw new Error('Tape is incomplete. It has no end record.');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Tape line ${lineNumber}: ${detail}`, { cause: error });
  } finally {
    lines.close();
    input.destroy();
  }
}
