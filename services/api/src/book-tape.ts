import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import type { BookLevel } from '@market-reps/arena-contract';
import { isBookSide } from './book-levels.ts';

export const PHOENIX_BOOK_SOURCE = 'wss://perp-api.phoenix.trade/v1/ws';
export const BOOK_TAPE_FORMAT = 'phoenix-l2-v1';
export const BOOK_TAPE_MARKET = 'SOL';

const gapReasons = ['socket-closed', 'socket-error', 'book-timeout', 'invalid-book', 'cursor-regressed', 'subscription-rejected'] as const;
const endReasons = ['duration', 'interrupted', 'size-limit', 'subscription-rejected'] as const;

export type TapeGapReason = (typeof gapReasons)[number];
export type TapeEndReason = (typeof endReasons)[number];

export type BookSnapshot = {
  timestamp: number;
  slot: number;
  slotIndex: number;
  bids: BookLevel[];
  asks: BookLevel[];
};

export type TapeHeader = {
  kind: 'header';
  format: typeof BOOK_TAPE_FORMAT;
  source: typeof PHOENIX_BOOK_SOURCE;
  symbol: typeof BOOK_TAPE_MARKET;
  startedAt: number;
  durationMs: number;
  bookTimeoutMs: number;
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
  const { timestamp, slot, slotIndex, bids, asks } = value;
  if (!isInteger(timestamp, 1) || !isInteger(slot, 1) || !isInteger(slotIndex) || !isBookSide(bids) || !isBookSide(asks)) return;
  if (bids.some(([price], index) => index > 0 && price >= bids[index - 1][0]) ||
      asks.some(([price], index) => index > 0 && price <= asks[index - 1][0]) ||
      (bids.length > 0 && asks.length > 0 && bids[0][0] > asks[0][0])) return;
  return { timestamp, slot, slotIndex, bids, asks };
}

export function cursorRegressed(book: BookSnapshot, previous: BookSnapshot | undefined) {
  return previous !== undefined && (book.slot < previous.slot || (book.slot === previous.slot && book.slotIndex < previous.slotIndex));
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

  try {
    for await (const line of lines) {
      lineNumber++;
      const row = JSON.parse(line) as Record<string, unknown>;
      if (row === null || typeof row !== 'object' || finished) throw new Error('Unexpected tape record.');
      if (lineNumber === 1) {
        const { kind, format, source, symbol, startedAt, durationMs, bookTimeoutMs } = row;
        if (kind !== 'header' || format !== BOOK_TAPE_FORMAT || source !== PHOENIX_BOOK_SOURCE || symbol !== BOOK_TAPE_MARKET ||
            !isInteger(startedAt, 1) || !isInteger(durationMs, 1) || !isInteger(bookTimeoutMs, 1)) throw new Error('Invalid tape header.');
        yield { kind, format, source, symbol, startedAt, durationMs, bookTimeoutMs };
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
        if (!book || cursorRegressed(book, lastBook)) throw new Error('Invalid Phoenix book in tape.');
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
