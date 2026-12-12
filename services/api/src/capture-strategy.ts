import { appendFileSync, closeSync, fsyncSync, mkdirSync, openSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openEvidenceStore } from './evidence.ts';
import { capturePhoenixTape } from '@market-reps/execution/phoenix/tape';
import { collectPoolTrades, spotPools } from './spot-trades.ts';
import type { SpotTapeHeader, SpotTapeEnd, SpotPoll } from './spot-trades.ts';

const intervalMs = 16_000;

async function captureSpot(destination: string, key: string, durationMs: number, dailyLimit: number, signal: AbortSignal) {
  const budget = openEvidenceStore();
  try {
    const file = openSync(destination, 'wx', 0o600);
    const startedAt = Date.now();
    const started = performance.now();
    const header: SpotTapeHeader = { kind: 'header', format: 'coingecko-sol-flow-v1', source: 'CoinGecko', startedAt, intervalMs, pools: spotPools };
    const write = (record: SpotTapeHeader | SpotPoll | SpotTapeEnd) => appendFileSync(file, `${JSON.stringify(record)}\n`);
    let requests = 0;
    let successfulPolls = 0;
    try {
      write(header);
      for (let next = 0; next < durationMs && !signal.aborted; next += intervalMs) {
        const waitMs = Math.max(0, next - (performance.now() - started));
        try { await delay(waitMs, undefined, { signal }); } catch (error) { if (signal.aborted) break; throw error; }
        const limit = budget.reserveLiveCapture(Date.now(), 15_000, dailyLimit, spotPools.length);
        if (limit) {
          for (const pool of spotPools) write({ kind: 'spot-poll', pool: pool.address, receivedAt: Date.now(), status: 'unavailable', reason: 'budget' });
          if (limit.dailyLimitReached) break;
          continue;
        }
        requests += spotPools.length;
        const timeout = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
        await Promise.all(spotPools.map(async pool => {
          const poll = await collectPoolTrades(pool.address, key, timeout);
          write(poll);
          if (poll.status === 'ok') successfulPolls++;
        }));
      }
      write({ kind: 'end', endedAt: Date.now() });
      fsyncSync(file);
      return { requests, successfulPolls };
    } finally {
      closeSync(file);
    }
  } finally {
    budget.close();
  }
}

try {
  const [output, seconds = '64', extra] = process.argv.slice(2);
  const duration = Number(seconds);
  if (!output || extra !== undefined || !Number.isSafeInteger(duration) || duration < 17 || duration > 300) {
    throw new Error('Usage: npm run capture:strategy -- <new-folder> [seconds, 17-300]');
  }
  const dailyLimit = Number(process.env.MARKET_REPS_DAILY_LIVE_CAPTURES || 120);
  if (!Number.isSafeInteger(dailyLimit) || dailyLimit < 1) throw new Error('Invalid daily market data budget.');
  const key = process.env.COINGECKO_ANALYST_API_KEY || process.env.COINGECKO_PRO_API_KEY;
  if (!key) throw new Error('A CoinGecko Analyst or Pro API key is required.');
  const folder = resolve(process.env.INIT_CWD || process.cwd(), output);
  mkdirSync(dirname(folder), { recursive: true });
  mkdirSync(folder, { mode: 0o700 });

  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  const guard = async <T>(work: Promise<T>) => {
    try { return await work; } catch (error) { stop.abort(); throw error; }
  };
  try {
    const durationMs = duration * 1_000;
    const [book, spot] = await Promise.allSettled([
      guard(capturePhoenixTape(join(folder, 'phoenix.ndjson'), durationMs, stop.signal)),
      guard(captureSpot(join(folder, 'spot.ndjson'), key, durationMs, dailyLimit, stop.signal)),
    ]);
    if (book.status === 'rejected') throw book.reason;
    if (spot.status === 'rejected') throw spot.reason;
    console.log(JSON.stringify({ folder, ...spot.value }));
    if (spot.value.successfulPolls === 0) process.exitCode = 1;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Strategy capture failed.');
  process.exitCode = 1;
}
