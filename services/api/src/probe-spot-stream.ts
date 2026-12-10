import { reserveSpotStream, streamSpotTrades } from './spot-stream.ts';
import { spotPools } from './spot-trades.ts';

async function probe(key: string, durationMs: number, maxFrames: number) {
  const pools = new Map<string, { venue: string; lagMs: number[] }>(spotPools.map(pool => [pool.address, { venue: pool.venue, lagMs: [] }]));
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  let malformedTrades = 0;
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    const result = await streamSpotTrades(key, durationMs, maxFrames, (trade, receivedAt) => {
      const pool = typeof trade.pa === 'string' ? pools.get(trade.pa) : undefined;
      const at = trade.t;
      if (!pool || trade.n !== 'solana' || typeof at !== 'number' || !Number.isSafeInteger(at) || at <= 0 || at > receivedAt) {
        malformedTrades++;
        return;
      }
      pool.lagMs.push(receivedAt - at);
    }, stop.signal);
    return {
      ...result, malformedTrades, timestampField: 'CoinGecko last_updated_at',
      pools: [...pools.values()].map(({ venue, lagMs }) => {
        const ordered = lagMs.slice().sort((left, right) => left - right);
        return { venue, samples: ordered.length, p95UpdateLagMs: ordered.at(Math.ceil(ordered.length * 0.95) - 1) ?? null,
          withinWindow: ordered.filter(lag => lag <= 20_000).length };
      }),
    };
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}

try {
  const [seconds = '20', frames = '60', extra] = process.argv.slice(2);
  const duration = Number(seconds);
  const maxFrames = Number(frames);
  if (extra !== undefined || !Number.isSafeInteger(duration) || duration < 5 || duration > 60 || !Number.isSafeInteger(maxFrames) || maxFrames < 10 || maxFrames > 100) {
    throw new Error('Usage: npm run probe:spot-stream -- [seconds, 5-60] [received-frame limit, 10-100]');
  }
  const { key, reservedCredits } = reserveSpotStream(maxFrames);
  const report = await probe(key, duration * 1_000, maxFrames);
  console.log(JSON.stringify({ ...report, reservedCredits }, null, 2));
  if (report.pools.some(pool => pool.samples === 0)) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : 'CoinGecko stream probe could not run.');
  process.exitCode = 1;
}
