import type { FastifyInstance } from 'fastify';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import {buildPhoenixStrategyGraph,compilePhoenixSignalGraph} from '@market-reps/execution/phoenix';
import type { ExecutionFrame } from '@market-reps/execution/phoenix';
import type { TerminalQuote } from '@market-reps/arena-contract';
import { isArenaMarket, marketBase } from '@market-reps/arena-contract';
import { terminalBook } from './terminal-stream.ts';
import { readPhoenixBook } from './phoenix-book.ts';

function quote(book: NonNullable<ExecutionFrame['book']>, at: number): TerminalQuote {
  return {
    at,
    slot: book.slot,
    bid: book.bids[0][0],
    ask: book.asks[0][0],
    bids: book.bids.slice(0, 8),
    asks: book.asks.slice(0, 8),
  };
}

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
  const segments: TerminalQuote[][] = [];
  let current: TerminalQuote[] = [];
  for (const frame of frames) {
    const bid = frame.book?.bids[0]?.[0],
      ask = frame.book?.asks[0]?.[0],
      prior = current.at(-1);
    if (!bid || !ask || bid >= ask || (prior && frame.at - prior.at > 1000)) {
      current = [];
    }
    if (frame.book && bid && ask && bid < ask) {
      if (!current.length) segments.push(current);
      const {quote,signal}=terminalBook(frame.book,frame.at);
      const sample={...quote,signal};
      current.push(sample);
    }
  }
  return { market, segments };
}
export function registerTerminalGraph(app: FastifyInstance) {
  const graph=buildPhoenixStrategyGraph([{kind:'imbalance',threshold:60,variantId:'bid-support'}])!;
  const evaluator=compilePhoenixSignalGraph(graph);
  const pending = new Map<string, Promise<TerminalQuote>>();
  app.get<{ Params: { market: string } }>('/api/terminal/markets/:market/book', async ({ params }, reply) => {
    if (!isArenaMarket(params.market)) return reply.code(400).send({ error: 'Choose a Phoenix market.' });
    reply.header('Cache-Control', 'no-store');
    const market = params.market;
    let request = pending.get(market);
    if (!request) {
      request = readPhoenixBook(marketBase(market))
        .then(({book,receivedAt})=>({...quote(book,receivedAt),signal:{graph,values:evaluator.evaluate(book,()=>undefined).values}}))
        .finally(() => pending.delete(market));
      pending.set(market, request);
    }
    try {
      return await request;
    } catch {
      return reply.code(503).send({ error: 'Phoenix book unavailable. Retrying live feed.' });
    }
  });
  app.get<{ Params: { market: string } }>(
    '/api/terminal/markets/:market/chart',
    async ({ params }, reply) => {
      if (!['BTC-PERP', 'SOL-PERP'].includes(params.market))
        return reply
          .code(404)
          .send({
            error:
              'No public recorded price series for this market. Open a worksheet to record a paper round.',
          });
      return read(params.market);
    },
  );
}
