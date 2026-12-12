import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { document } from './artifacts.ts';
import { makerLifecycleFile, makerLifecycleReceipt } from './order-evidence.ts';
import { makerArtifacts, readMakerLock, replayMakerEvents, startMakerRun } from './phoenix/maker-run.ts';

try {
  const [folder, ...extra] = process.argv.slice(2);
  if (!folder || extra.length) throw new Error('Usage: npm run execution:verify -- <completed-maker-run>');
  const [lockRaw, input, ...original] = await Promise.all([
    'maker-lock.json', 'maker-events.ndjson', 'decisions.ndjson', 'public-fill-comparison.ndjson',
    makerLifecycleFile, 'receipt.json', makerLifecycleReceipt,
  ].map(file => readFile(join(folder, file), 'utf8')));
  const lock = readMakerLock(lockRaw);
  if (lockRaw !== document(lock)) throw new Error('The saved maker lock is not in its original canonical format.');
  const run = startMakerRun(lock);
  replayMakerEvents(input, run);
  const result = makerArtifacts(lock, input, run);
  const artifacts = [
    ['decisions', result.decisionLedger], ['public fill comparison', result.publicFillComparison],
    ['quote lifecycle', result.quoteLifecycle], ['run receipt', document(result.receipt)],
    ['lifecycle receipt', document(result.lifecycleReceipt)],
  ] as const;
  const mismatch = artifacts.findIndex(([, value], index) => value !== original[index]);
  if (mismatch !== -1) throw new Error('Offline replay differs from the saved ' + artifacts[mismatch][0] + '.');
  console.log(document({ verified: true, market: 'SOL-PERP', ...result.receipt,
    quoteLifecycleSha256: result.lifecycleReceipt.quoteLifecycleSha256 }).trimEnd());
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Maker verification failed.');
  process.exitCode = 1;
}
