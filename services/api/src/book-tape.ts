import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import type { BookLevel } from '@market-reps/arena-contract';
import { isBookSide } from './book-levels.ts';

export const PHOENIX_BOOK_SOURCE = 'wss://perp-api.phoenix.trade/v1/ws';
export const PHOENIX_BOOK_SNAPSHOT = 'https://perp-api.phoenix.trade/v1/view/orderbook/SOL?bypassExecutionBand=false';
export const PHOENIX_HTTP_MAX_ROUND_TRIP_MS = 650;
export const BOOK_TAPE_FORMAT = 'phoenix-l2-v1';
export const BOOK_TAPE_MARKET = 'SOL';

const gapReasons = ['socket-closed', 'socket-error', 'book-timeout', 'invalid-book', 'cursor-regressed', 'subscription-rejected'] as const;
const endReasons = ['duration', 'interrupted', 'size-limit', 'subscription-rejected'] as const;

export type TapeGapReason = (typeof gapReasons)[number];
export type TapeEndReason = (typeof endReasons)[number];

export type BookSnapshot = {
  slot: number;
  bids: BookLevel[];
  asks: BookLevel[];
} & ({ timestamp: number; slotIndex: number; transport?: undefined } |
  { timestamp: null; slotIndex: null; transport: 'http'; requestedAt: number });

export type TapeHeader = {
  kind: 'header';
  format: typeof BOOK_TAPE_FORMAT;
  source: typeof PHOENIX_BOOK_SOURCE;
  symbol: typeof BOOK_TAPE_MARKET;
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

export function parseBookSnapshot(value: Record<string, unknown>): BookSnapshot | undefined {
  const { timestamp, slot, slotIndex, bids, asks, transport, requestedAt } = value;
  if (!isInteger(slot, 1) || !isBookSide(bids) || !isBookSide(asks)) return;
  if (bids.some(([price], index) => index > 0 && price >= bids[index - 1][0]) ||
      asks.some(([price], index) => index > 0 && price <= asks[index - 1][0]) ||
      (bids.length > 0 && asks.length > 0 && bids[0][0] > asks[0][0])) return;
  if (transport === 'http' && timestamp === null && slotIndex === null && isInteger(requestedAt, 1)) {
    return { timestamp, slot, slotIndex, bids, asks, transport, requestedAt };
  }
  if (transport === undefined && isInteger(timestamp, 1) && isInteger(slotIndex)) return { timestamp, slot, slotIndex, bids, asks };
}

export function cursorRegressed(book: BookSnapshot, previous: BookSnapshot | undefined) {
  if (!previous || book.slot > previous.slot) return false;
  return book.slot < previous.slot || book.slotIndex === null || previous.slotIndex === null || book.slotIndex < previous.slotIndex;
}

export async function* readBookTape(path: string): AsyncGenerator<TapeHeader | TapeEvent> {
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
        if (kind !== 'header' || format !== BOOK_TAPE_FORMAT || source !== PHOENIX_BOOK_SOURCE || symbol !== BOOK_TAPE_MARKET ||
            !isInteger(startedAt, 1) || !isInteger(durationMs, 1) || !isInteger(bookTimeoutMs, 1) ||
            (snapshotSource !== undefined && snapshotSource !== PHOENIX_BOOK_SNAPSHOT)) throw new Error('Invalid tape header.');
        allowsHttp = snapshotSource === PHOENIX_BOOK_SNAPSHOT;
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
