import { fetchPhoenixMarketRules } from '@market-reps/execution/phoenix/tape';
import { isArenaMarket, marketBase } from '@market-reps/arena-contract';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { openEvidenceStore } from './evidence.ts';
import { parsePerpCohort } from './perp-cohort.ts';
import { parsePerpStrategySpec } from './strategy-evaluation.ts';
import { recordPerp } from './record-perp.ts';

try {
  const { positionals: [output, seconds = '180', config, extra], values } = parseArgs({
    allowPositionals: true, options: { cohort: { type: 'string' }, market: { type: 'string' }, 'without-coingecko': { type: 'boolean' } },
  });
  const duration = Number(seconds);
  if (!output || extra !== undefined || !Number.isSafeInteger(duration) || duration < 30 || duration > 900) {
    throw new Error('Usage: npm run capture:perp -- <new-folder> [seconds, 30-900] [perp-strategy.json] [--cohort drafts.json] [--market SYMBOL-PERP] [--without-coingecko]');
  }
  const root = process.env.INIT_CWD || process.cwd();
  const source = config ? resolve(root, config) : new URL('../perp-strategy-example.json', import.meta.url);
  const spec = parsePerpStrategySpec(JSON.parse(readFileSync(source, 'utf8')));
  const candidates = values.cohort ? parsePerpCohort(JSON.parse(readFileSync(resolve(root, values.cohort), 'utf8'))) : undefined;
  const folder = resolve(root, output);
  const owner = randomUUID();
  const market = values.market;
  if (market !== undefined && !isArenaMarket(market)) throw new Error('Choose a canonical Phoenix market such as ETH-PERP.');
  if (market && market !== 'SOL-PERP' && candidates) throw new Error('Use Arena to lock strategy variants for this market.');
  const marketRules = market ? { id: market, rules: await fetchPhoenixMarketRules(marketBase(market)) } : undefined;
  const now = Date.now();
  const evidence = openEvidenceStore();
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    if (!evidence.claimForwardCapture(owner, now, now + duration * 1_000 + 15_000)) throw new Error('A shared forward collector is already running.');
    const report = await recordPerp(folder, spec, duration, stop.signal, evidence, candidates, !values['without-coingecko'], marketRules);
    console.log(JSON.stringify(report));
    if (!report.successfulPolls) process.exitCode = 1;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    evidence.releaseForwardCapture(owner);
    evidence.close();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Perp forward capture failed.');
  process.exitCode = 1;
}
