import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { document } from '../artifacts.ts';
import { sha256 } from '../order-evidence.ts';
import { startPaperStream } from './paper-loop.ts';
import type { PaperStreamLock } from './paper-loop.ts';

export const lockFile = 'stream-lock.json';
export const tapeFile = 'events.ndjson';

export function paperArtifacts(run: ReturnType<ReturnType<typeof startPaperStream>['finish']>) {
  return [
    ['decisions.ndjson', run.decisions], ['order-intents.ndjson', run.intents], ['account-events.ndjson', run.accountEvents],
    ['funding.ndjson', run.funding], ['receipt.json', document(run.receipt)],
  ] as const;
}

export type OpenPaperStream = (lock: PaperStreamLock) => ReturnType<typeof startPaperStream> | Promise<ReturnType<typeof startPaperStream>>;

export async function readVerifiedPaperRound(source: string, start: OpenPaperStream = startPaperStream) {
  const [raw, input] = await Promise.all([readFile(join(source, lockFile), 'utf8'), readFile(join(source, tapeFile), 'utf8')]);
  const lock = JSON.parse(raw) as PaperStreamLock;
  if (raw !== document(lock)) throw new Error('The paper stream lock is not canonical.');
  const run = await start(lock);
  for (const line of input.trimEnd().split('\n')) run.ingest(JSON.parse(line));
  const result = run.finish(sha256(input));
  for (const [file, contents] of paperArtifacts(result)) {
    if (await readFile(join(source, file), 'utf8') !== contents) throw new Error('Replay differs from shadow evidence in ' + file + '.');
  }
  return { raw, input, result };
}

export async function replayPhoenixPaperRound(source: string) {
  const { result } = await readVerifiedPaperRound(source);
  return result;
}
