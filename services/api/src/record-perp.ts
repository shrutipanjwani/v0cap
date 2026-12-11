import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { PerpCohortCandidate, PerpStrategySpec } from '@market-reps/arena-contract';
import { openEvidenceStore } from './evidence.ts';
import { createPerpForwardLock } from './forward-protocol.ts';
import { createPerpCohortLock } from './perp-cohort.ts';
import { capturePerpContext } from './perp-context.ts';
import { capturePhoenixBasis, phoenixBasisFile } from './phoenix-basis.ts';
import { capturePhoenixTape } from './phoenix-capture.ts';
import { capturePhoenixFlow } from './phoenix-flow.ts';

export async function recordPerp(folder: string, spec: PerpStrategySpec, duration: number, signal: AbortSignal,
  evidence: ReturnType<typeof openEvidenceStore>, candidates?: PerpCohortCandidate[], includeCoinGecko = true) {
  const now = Date.now();
  mkdirSync(dirname(folder), { recursive: true });
  mkdirSync(folder, { mode: 0o700 });
  const lock = createPerpForwardLock(spec, Date.now());
  writeFileSync(join(folder, 'trial-lock.json'), JSON.stringify(lock) + '\n', { flag: 'wx', mode: 0o600, flush: true });
  if (candidates) {
    const cohort = createPerpCohortLock(candidates, lock.commitment, lock.lockedAt);
    writeFileSync(join(folder, 'cohort-lock.json'), JSON.stringify(cohort) + '\n', { flag: 'wx', mode: 0o600, flush: true });
  }
  const configured = includeCoinGecko ? process.env.COINGECKO_ANALYST_API_KEY || process.env.COINGECKO_PRO_API_KEY : undefined;
  const limit = Number(process.env.MARKET_REPS_DAILY_LIVE_CAPTURES || 120);
  const credits = configured && Number.isSafeInteger(limit) && limit >= 1 && !evidence.reserveLiveCapture(now, 15_000, limit) ? 1 : 0;
  const results = await Promise.allSettled([
    capturePhoenixTape(join(folder, 'phoenix.ndjson'), duration * 1_000, signal, true, join(folder, 'phoenix-live-fills.ndjson')),
    capturePhoenixFlow(join(folder, 'phoenix-fills.ndjson'), duration * 1_000, spec.flowWindowMs, signal),
    capturePerpContext(signal, credits ? configured : undefined).then(context => {
      writeFileSync(join(folder, 'perp-context.json'), JSON.stringify(context) + '\n', { flag: 'wx', mode: 0o600, flush: true });
      return context;
    }),
    capturePhoenixBasis(join(folder, phoenixBasisFile), duration * 1_000, signal),
  ] as const);
  const [book, fills, context, basis] = results;
  if (book.status === 'rejected') throw book.reason;
  if (fills.status === 'rejected') throw fills.reason;
  if (context.status === 'rejected') throw context.reason;
  if (basis.status === 'rejected') throw basis.reason;
  return { folder, ...fills.value, context: context.value.status, reservedCredits: credits, basisFrames: basis.value };
}
