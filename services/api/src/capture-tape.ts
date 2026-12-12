import { resolve } from 'node:path';
import { readBookTape } from '@market-reps/execution/phoenix/tape';
import type { TapeEndReason, TapeGapReason, TapeHeader } from '@market-reps/execution/phoenix/tape';
import { capturePhoenixTape } from '@market-reps/execution/phoenix/tape';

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
    if (!inspect) await capturePhoenixTape(path, duration * 1_000);
    await inspectTape(path);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
