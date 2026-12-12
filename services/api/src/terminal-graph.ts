import type { FastifyInstance } from 'fastify';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import type { ExecutionFrame } from '@market-reps/execution/phoenix';
type Quote = { at: number; bid: number; ask: number };
async function read(market: string) {
  let frames: ExecutionFrame[];
  if (market === 'BTC-PERP') {
    const bytes = await readFile(new URL('../fixtures/btc-execution.json.gz', import.meta.url));
    frames = JSON.parse(gunzipSync(bytes).toString()).frames;
  } else {
    const raw = await readFile(new URL('../fixtures/sol-perp-execution.ndjson', import.meta.url), 'utf8');
    frames = raw
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((r) => r.kind === 'book' || r.kind === 'gap')
      .map((r) => ({ at: r.receivedAt, book: r.kind === 'book' ? r : null }));
  }
  const segments: Quote[][] = [];
  let current: Quote[] = [];
  for (const frame of frames) {
    const bid = frame.book?.bids[0]?.[0],
      ask = frame.book?.asks[0]?.[0],
      prior = current.at(-1);
    if (!bid || !ask || bid >= ask || (prior && frame.at - prior.at > 1000)) {
      current = [];
    }
    if (bid && ask && bid < ask) {
      if (!current.length) segments.push(current);
      current.push({ at: frame.at, bid, ask });
    }
  }
  return { market, segments };
}
export function registerTerminalGraph(app: FastifyInstance) {
  app.get<{ Params: { market: string } }>('/api/terminal/markets/:market/chart', async ({ params }, reply) => {
    if (!['BTC-PERP', 'SOL-PERP'].includes(params.market))
      return reply
        .code(404)
        .send({ error: 'No public recorded price series for this market. Open a worksheet to record a paper round.' });
    return read(params.market);
  });
}
