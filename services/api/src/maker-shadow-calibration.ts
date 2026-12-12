import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { document, makerLifecycleFile, paperQuoteOutcomes, sha256 } from '@market-reps/execution';
import { makerArtifacts, paperPilotPolicy, readMakerLock, replayMakerEvents, startMakerRun } from '@market-reps/execution/phoenix';
import { loadPhoenixLiveFills } from '@market-reps/execution/phoenix/tape';
import { comparePilotFill, readCalibrationBooks } from './maker-pilot-model.ts';

const [folder] = process.argv.slice(2);
if (!folder || process.argv.length !== 3) throw new Error('Supply a completed one-lot maker paper capture directory.');
const read = (file: string) => readFile(join(folder, file), 'utf8');
const [lockText, events, recordedLifecycle, books, feed] = await Promise.all([
  read('maker-lock.json'), read('maker-events.ndjson'), read(makerLifecycleFile), readCalibrationBooks(join(folder, 'phoenix.ndjson')),
  loadPhoenixLiveFills(join(folder, 'phoenix-live-fills.ndjson')),
]);
const lock = readMakerLock(lockText);
if (lock.policy.version !== paperPilotPolicy.version || !feed) throw new Error('The calibration rehearsal requires the one-lot lock and a recorded fills stream.');
const run = startMakerRun(lock);
replayMakerEvents(events, run);
const replay = makerArtifacts(lock, events, run);
assert.equal(replay.quoteLifecycle, recordedLifecycle, 'Replayed quote lifecycle differs from shadow.');
const quotes = paperQuoteOutcomes(replay.lifecycle).map(order => {
  const { acknowledgedAt, endedAt } = order;
  if (acknowledgedAt === null || endedAt === null) return { clientOrderId: order.clientOrderId, side: order.side,
    eligible: false, gaps: [order.endedReason ?? 'incomplete-paper-window'] };
  return { ...comparePilotFill(order, lock.rules, books, feed.frames, { openAt: acknowledgedAt, ackReceivedAt: acknowledgedAt,
    closeAt: endedAt, actualLots: null, firstVenueFillAt: null }), acknowledgedAt, endedAt, endedReason: order.endedReason };
});
const result = document({ mode: 'shadow', market: lock.rules.symbol, inputSha256: sha256(events), lifecycleSha256: sha256(recordedLifecycle),
  booksSha256: sha256(document(books)), fillsSha256: sha256(feed.raw), eligibleQuotes: quotes.filter(row => row.eligible).length, quotes });
const output = join(folder, 'shadow-calibration.json');
try { await writeFile(output, result, { flag: 'wx', mode: 0o600, flush: true }); }
catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  assert.equal(await readFile(output, 'utf8'), result, 'Saved calibration differs from replay.');
}
console.log(result.trimEnd());
