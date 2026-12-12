import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import type { StrategySpec } from '@market-reps/arena-contract';
import { openEvidenceStore } from './evidence.ts';
import { createForwardLock } from './forward-protocol.ts';
import { capturePhoenixTape } from '@market-reps/execution/phoenix/tape';
import { reserveSpotStream, SpotBudgetError } from './spot-stream.ts';
import { evaluateForward, parseStrategySpec } from './strategy-evaluation.ts';
import { captureVerifiedSpot } from './verified-spot.ts';

async function capture(folder: string, spec: StrategySpec, durationMs: number, maxFrames: number, signal: AbortSignal) {
  if (existsSync(folder)) throw new Error('The forward capture folder already exists.');
  const owner = randomUUID();
  const now = Date.now();
  const evidence = openEvidenceStore();
  try {
    if (!evidence.claimForwardCapture(owner, now, now + durationMs + 15_000)) {
      throw new Error('A shared forward collector is already running.');
    }
    const { key, reservedCredits } = reserveSpotStream(maxFrames);
    const rpc = process.env.MARKET_REPS_SOLANA_RPC_URL;
    const fallback = process.env.MARKET_REPS_SOLANA_RPC_FALLBACK_URL;
    const rpcs = new Set([rpc || 'https://api.mainnet.solana.com']);
    if (fallback) rpcs.add(fallback);
    else if (!rpc) rpcs.add('https://solana-rpc.publicnode.com');

    mkdirSync(dirname(folder), { recursive: true });
    mkdirSync(folder, { mode: 0o700 });
    writeFileSync(join(folder, 'trial-lock.json'), JSON.stringify(createForwardLock(spec, Date.now())) + '\n', { flag: 'wx', mode: 0o600, flush: true });
    const stop = new AbortController();
    const sharedSignal = AbortSignal.any([signal, stop.signal]);
    const [book, spot] = await Promise.allSettled([
      capturePhoenixTape(join(folder, 'phoenix.ndjson'), durationMs, sharedSignal, true).catch(error => { stop.abort(); throw error; }),
      captureVerifiedSpot(join(folder, 'spot-stream.ndjson'), key, [...rpcs], durationMs, maxFrames, sharedSignal).finally(() => stop.abort()),
    ]);
    if (book.status === 'rejected') throw book.reason;
    if (spot.status === 'rejected') throw spot.reason;
    return { folder, ...spot.value, reservedCredits };
  } finally {
    evidence.releaseForwardCapture(owner);
    evidence.close();
  }
}

try {
  const { positionals: [output, seconds = '240', frames = '235', config, extra], values } = parseArgs({
    allowPositionals: true, options: { continuous: { type: 'boolean' } },
  });
  const duration = Number(seconds);
  const maxFrames = Number(frames);
  if (!output || extra !== undefined || !Number.isSafeInteger(duration) || duration < 30 || duration > 300 ||
      !Number.isSafeInteger(maxFrames) || maxFrames < 20 || maxFrames > 600) {
    throw new Error('Usage: npm run capture:forward -- [--continuous] <output> [seconds, 30-300] [frame limit, 20-600] [strategy.json]');
  }
  const root = process.env.INIT_CWD || process.cwd();
  const source = config ? resolve(root, config) : new URL('../strategy-example.json', import.meta.url);
  const spec = parseStrategySpec(JSON.parse(readFileSync(source, 'utf8')));
  const outputPath = resolve(root, output);
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    do {
      const folder = values.continuous ? join(outputPath, `${Date.now()}-${randomUUID()}`) : outputPath;
      try {
        const report = await capture(folder, spec, duration * 1_000, maxFrames, stop.signal);
        console.log(JSON.stringify(report));
        if (!report.verifiedTransactions && !stop.signal.aborted) throw new Error('The shared tape received no verifiable Solana trades. Collection paused.');
        if (values.continuous && report.verifiedTransactions && !stop.signal.aborted) {
          const scored = await evaluateForward(folder, spec);
          writeFileSync(join(folder, 'forward-report.json'), JSON.stringify(scored, null, 2) + '\n', { flag: 'wx', mode: 0o600, flush: true });
          console.log(JSON.stringify({ state: 'segment-scored', windows: scored.trials.length, comparable: scored.comparison.comparableTrials }));
        }
      } catch (error) {
        if (!values.continuous || !(error instanceof SpotBudgetError)) throw error;
        console.log(JSON.stringify({ state: error.dailyLimitReached ? 'daily-budget-paused' : 'capture-cooldown',
          resumeAt: new Date(Date.now() + error.retryAfter * 1_000).toISOString() }));
        await delay(error.retryAfter * 1_000, undefined, { signal: stop.signal }).catch(error => { if (!stop.signal.aborted) throw error; });
      }
    } while (values.continuous && !stop.signal.aborted);
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Forward capture failed.');
  process.exitCode = 1;
}
