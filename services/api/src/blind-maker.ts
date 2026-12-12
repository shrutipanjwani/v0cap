import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { link, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { document, sha256 } from '@market-reps/execution';
import { makerPolicy, type PhoenixMarketUnits } from '@market-reps/execution/phoenix';
import { loadPhoenixLiveFills } from '@market-reps/execution/phoenix/tape';
import { comparePilotFill, readCalibrationBooks } from './maker-pilot-model.ts';
import type { PilotIntent } from './phoenix-pilot-venue.ts';

export const methods = ['displayed-queue-at-ack-v2', 'displayed-queue-with-uncross-v1', 'zero-queue-with-uncross-v1'] as const;
export const criteria = { protocol: 'phoenix-blind-maker-v1', market: 'SOL-PERP', lotsPerQuote: 1,
  entryLatencyMs: makerPolicy.orderLatencyMs, maxBookAgeMs: makerPolicy.bookMaxAgeMs, primaryModel: methods[2], methods,
  minimumPrecision: 0.90, minimumRecall: 0.80, minimumDefiniteCoverage: 0.80,
  familyErrorProbability: 0.05, independentBlock: 'UTC day', evidenceUnit: 'first approved pair per day' } as const;

export async function blindVersion() {
  const files = ['./blind-maker.ts', './blind-maker-score.ts', './maker-pilot-model.ts', '../../../package-lock.json',
    ...['maker-matching', 'maker-policy', 'live-fills', 'book-tape', 'market'].map(name => '../../../packages/execution/phoenix/' + name + '.ts')];
  const hashes = await Promise.all(files.map(async path => sha256(await readFile(new URL(path, import.meta.url), 'utf8'))));
  return sha256(document({ criteria, hashes }));
}

export type BlindTerms = { signature: string; capture: string; intents: PilotIntent[]; rules: PhoenixMarketUnits;
  lastValidSlot: string; submittedAt: number; lock: string; cohort: 'development' | 'prospective' };

export async function publishBlind(path: string, value: unknown) {
  const bytes = document(value);
  const temp = path + '.' + randomUUID();
  await writeFile(temp, bytes, { flag: 'wx', mode: 0o600, flush: true });
  try { await link(temp, path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    assert.equal(await readFile(path, 'utf8'), bytes, 'Sealed artifact differs from this run.');
  } finally { await unlink(temp); }
}

export async function predict(terms: BlindTerms, tapeDirectory: string) {
  assert.equal(terms.lock, await blindVersion(), 'Use the scorer revision frozen at approval.');
  assert.equal(terms.intents.length, 2);
  assert.deepEqual(terms.intents.map(i => i.side).sort(), ['buy', 'sell']);
  assert.equal(new Set(terms.intents.map(i => i.clientOrderId)).size, 2);
  assert.ok(terms.intents.every(i => i.requestedBaseLots === '1'));
  const [books, tape] = await Promise.all([readCalibrationBooks(join(tapeDirectory, 'book.ndjson')),
    loadPhoenixLiveFills(join(tapeDirectory, 'fills.ndjson'))]);
  const openAt = terms.submittedAt + criteria.entryLatencyMs;
  const expiry = BigInt(terms.lastValidSlot);
  const startBooks = books.filter(row => row.receivedAt <= terms.submittedAt);
  const afterSubmit = books.filter(row => row.receivedAt >= terms.submittedAt);
  const timed = afterSubmit.filter(row => row.kind === 'book' && row.timestamp !== null);
  const endBook = timed.find(row => row.kind === 'book' && BigInt(row.slot) > expiry);
  const lastBook = timed.filter(row => BigInt(row.slot) <= expiry && (!endBook || row.sequence < endBook.sequence)).at(-1);
  const gaps: string[] = [];
  const earliest = lastBook?.kind === 'book' && lastBook.timestamp !== null ? lastBook.timestamp * 1000 : null;
  const latest = endBook?.kind === 'book' && endBook.timestamp !== null ? endBook.timestamp * 1000 : null;
  if (earliest === null || latest === null || latest < earliest || earliest < openAt || latest - earliest > 1000) gaps.push('expiry-slot-not-resolved-to-one-second');
  if (afterSubmit.some(row => row.kind === 'gap' && (!endBook || row.sequence <= endBook.sequence))) gaps.push('book-stream-gap');
  const quotes = terms.intents.map(intent => {
    const models = methods.map(method => {
      const simulate = (closeAt: number) => comparePilotFill(intent, terms.rules, startBooks, tape?.frames ?? [],
        { openAt, closeAt, ackReceivedAt: openAt, actualLots: null, firstVenueFillAt: null, blind: true }, method);
      const conservative = simulate(earliest ?? openAt);
      const optimistic = simulate(latest ?? openAt);
      const reasons = [...new Set([...gaps, ...conservative.gaps, ...optimistic.gaps])];
      return { method, gaps: reasons, bookAgeMs: optimistic.bookAgeMs,
        lower: reasons.length ? null : conservative.modeledFillLowerBaseLots,
        upper: reasons.length ? null : optimistic.modeledFillUpperBaseLots,
        earliestFillMs: reasons.length ? null : optimistic.optimisticFirstFillMs,
        latestFillMs: reasons.length ? null : conservative.conservativeFirstFillMs };
    });
    return { id: intent.clientOrderId, side: intent.side, models };
  });
  return { terms, criteria, openAt, expirySlot: terms.lastValidSlot, earliestExpirySecond: earliest, latestExpirySecond: latest,
    publicBookSha256: sha256(document(books)), publicFillsSha256: tape ? sha256(tape.raw) : null, quotes };
}
export type Prediction = Awaited<ReturnType<typeof predict>>;
