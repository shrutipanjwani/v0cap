import { openSolArena } from '../sol-arena.ts';
import { openSolPromotion, type PromotionVenue, type Wire } from '../sol-promotion.ts';
import type { SolInput, SolOrder } from '@market-reps/execution/phoenix/sol-program';
import { setTimeout as delay } from 'node:timers/promises';

const [root, id, wallet] = process.argv.slice(2);
if (!process.send) throw new Error('Run through execution:verify-promotion.');
function remote<T>(method: string, ...args: unknown[]): Promise<T> {
  return new Promise((ok, fail) => {
    process.once('message', (reply: { result: T; error?: string }) =>
      reply.error ? fail(new Error(reply.error)) : ok(reply.result),
    );
    process.send!({ method, args });
  });
}
const venue: PromotionVenue = {
  wallet,
  cluster: 'phoenix-litesvm',
  slot: () => remote('slot'),
  blockHeight: () => remote('blockHeight'),
  status: (sig) => remote('status', sig),
  prepareDirectional: (order, program) => remote('prepare', order, program),
  broadcast: (wire) => remote('broadcast', wire),
  settled: async () => {
    throw new Error('Worker survived the injected crash.');
  },
};
const arena = openSolArena(root);
const worker = openSolPromotion(await arena.approved(id, 'phoenix-litesvm'), venue);
const start = Date.now();
function top(at: number, bid: number, ask: number): Extract<SolInput, { kind: 'book' }> {
  return { kind: 'book', book: { slot: 1, slotIndex: 0, timestamp: at, bids: [[bid, 1]], asks: [[ask, 1]] } };
}
worker.record(
  { kind: 'funding', effectiveAt: Math.floor(start / 3_600_000) * 3_600_000, rateQuoteLotsPerBaseLot: '0' },
  start,
);
worker.record(top(start, 99.93, 99.95), start);
await delay(4005);
const decisionAt = Date.now();
worker.record(top(decisionAt, 99.99, 100.01), decisionAt);
await worker.advance((wire: Wire, order: SolOrder) => remote('sign', wire, order));
throw new Error('Crash injection did not interrupt submission.');
