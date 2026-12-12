import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { marketBase } from '@market-reps/arena-contract';
import type { ArenaMarket, PerpCohortCandidate, PerpStrategySpec, ReplayMarketRules } from '@market-reps/arena-contract';
import { openEvidenceStore } from './evidence.ts';
import { createPerpForwardLock } from './forward-protocol.ts';
import { createPerpCohortLock } from './perp-cohort.ts';
import { capturePerpContext } from './perp-context.ts';
import { capturePhoenixBasis, phoenixBasisFile } from './phoenix-basis.ts';
import { crossVenueCoin, captureOrderedPhoenixMarket, capturePhoenixTape } from '@market-reps/execution/phoenix/tape';
import { capturePhoenixFlow } from './phoenix-flow.ts';

export async function recordPerp(folder: string, spec: PerpStrategySpec, duration: number, signal: AbortSignal,
  evidence: ReturnType<typeof openEvidenceStore>, candidates?: PerpCohortCandidate[], includeCoinGecko = true, market?: { id: ArenaMarket; rules: ReplayMarketRules }, exitTailMs = 0) {
  const symbol = marketBase(market?.id);
  const now = Date.now();
  mkdirSync(dirname(folder), { recursive: true });
  mkdirSync(folder, { mode: 0o700 });
  if (market) writeFileSync(join(folder, 'phoenix-market-rules.json'), JSON.stringify(market.rules) + '\n',
    { flag: 'wx', mode: 0o600, flush: true });
  const lock = createPerpForwardLock(spec, Date.now());
  writeFileSync(join(folder, 'trial-lock.json'), JSON.stringify(lock) + '\n', { flag: 'wx', mode: 0o600, flush: true });
  if (candidates) {
    const cohort = createPerpCohortLock(candidates, lock.commitment, lock.lockedAt);
    writeFileSync(join(folder, 'cohort-lock.json'), JSON.stringify(cohort) + '\n', { flag: 'wx', mode: 0o600, flush: true });
  }
  const coin = market?.rules.metadata ? crossVenueCoin(market.rules) : symbol === 'SOL' ? 'solana' : symbol === 'BTC' ? 'bitcoin' : null;
  const configured = includeCoinGecko && coin ? process.env.COINGECKO_ANALYST_API_KEY || process.env.COINGECKO_PRO_API_KEY : undefined;
  const limit = Number(process.env.MARKET_REPS_DAILY_LIVE_CAPTURES || 120);
  const credits = configured && Number.isSafeInteger(limit) && limit >= 1 && !evidence.reserveLiveCapture(now, 15_000, limit) ? 1 : 0;
  const decisionMs = duration * 1_000;
  const captureMs = decisionMs + exitTailMs;
  const results = await Promise.allSettled([
    market ? captureOrderedPhoenixMarket(folder, symbol, captureMs, signal) : capturePhoenixTape(join(folder, 'phoenix.ndjson'), captureMs, signal, true, join(folder, 'phoenix-live-fills.ndjson')),
    capturePhoenixFlow(join(folder, 'phoenix-fills.ndjson'), decisionMs, spec.flowWindowMs, signal, symbol),
    capturePerpContext(signal, credits ? configured : undefined, market?.id, coin).then(context => {
      writeFileSync(join(folder, 'perp-context.json'), JSON.stringify(context) + '\n', { flag: 'wx', mode: 0o600, flush: true });
      return context;
    }),
    capturePhoenixBasis(join(folder, phoenixBasisFile), decisionMs, signal, symbol),
  ] as const);
  const [book, fills, context, basis] = results;
  if (book.status === 'rejected') throw book.reason;
  if (fills.status === 'rejected') throw fills.reason;
  if (context.status === 'rejected') throw context.reason;
  if (basis.status === 'rejected') throw basis.reason;
  return { folder, ...fills.value, context: context.value.status, reservedCredits: credits, basisFrames: basis.value };
}
