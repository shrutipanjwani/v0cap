import { appendFileSync, closeSync, fsyncSync, openSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { readBookTape } from './phoenix/book-tape.ts';
import { readRecordedReplayRules } from './phoenix/rules.ts';
import { makerLifecycleFile, makerLifecycleReceipt, paperQuoteOutcomes } from './index.ts';
import { capturePhoenixTape } from './phoenix/capture.ts';
import { loadPhoenixLiveFills } from './phoenix/live-fills.ts';
import { bookEvent, fillsEvent } from './phoenix/maker-input.ts';
import { makerArtifacts, makerPolicy, paperPilotPolicy, readMakerLock, replayMakerEvents, startMakerRun } from './phoenix/index.ts';
import type { MakerEvent, MakerLock } from './phoenix/index.ts';
import { document, ndjson } from './artifacts.ts';

const write = (file: string, content: string) => writeFile(file, content, { flag: 'wx', mode: 0o600, flush: true });
const eventsName = 'maker-events.ndjson';
const lockName = 'maker-lock.json';

async function importRecorded(source: string) {
  const fills = await loadPhoenixLiveFills(join(source, 'phoenix-live-fills.ndjson'));
  if (!fills) throw new Error('Recorded replay requires a Phoenix live fills tape.');
  const events = fills.frames.flatMap(frame => fillsEvent(frame) ?? []);
  let bookEnd = 0;
  for await (const row of readBookTape(join(source, 'phoenix.ndjson'))) {
    if (row.kind === 'header') continue;
    if (row.kind === 'end') bookEnd = row.receivedAt;
    const event = bookEvent(row);
    if (event) events.push(event);
  }
  const end = Math.min(bookEnd, fills.endAt);
  if (!end) throw new Error('The recording has no shared market end.');
  const bounded = events.filter(event => event.at <= end).sort((left, right) => left.at - right.at);
  bounded.push({ kind: 'end', at: end });
  return ndjson(bounded);
}

async function capture(destination: string, run: ReturnType<typeof startMakerRun>, duration: number) {
  const handle = openSync(join(destination, eventsName), 'wx', 0o600);
  let sawBook = false;
  let subscribedToFills = false;
  function ingest(event: MakerEvent | undefined) {
    if (!event) return;
    appendFileSync(handle, document(event));
    run.ingest(event);
    if (event.kind === 'book') sawBook = true;
    if (event.kind === 'ready') subscribedToFills = true;
  }
  try {
    await capturePhoenixTape(join(destination, 'phoenix.ndjson'), duration * 1_000, undefined, true, join(destination, 'phoenix-live-fills.ndjson'), {
      book: row => ingest(bookEvent(row)),
      fills: row => ingest(fillsEvent(row)),
    });
    ingest({ kind: 'end', at: Date.now() });
    fsyncSync(handle);
  } finally { closeSync(handle); }
  if (!sawBook || !subscribedToFills) {
    throw new Error('Phoenix capture lacks book data or a confirmed fill subscription. Inspect the raw tapes and retry.');
  }
  return readFile(join(destination, eventsName), 'utf8');
}

async function finish(destination: string, input: string, lock: MakerLock, run: ReturnType<typeof startMakerRun>) {
  const { decisionLedger, publicFillComparison, quoteLifecycle, lifecycle, receipt, lifecycleReceipt } = makerArtifacts(lock, input, run);
  await Promise.all([
    write(join(destination, 'decisions.ndjson'), decisionLedger),
    write(join(destination, 'public-fill-comparison.ndjson'), publicFillComparison),
    write(join(destination, makerLifecycleFile), quoteLifecycle),
  ]);
  await write(join(destination, makerLifecycleReceipt), document(lifecycleReceipt));
  await write(join(destination, 'receipt.json'), document(receipt));
  if (lock.policy.version === paperPilotPolicy.version) {
    const quotes = paperQuoteOutcomes(lifecycle);
    const tape = input.trimEnd();
    const last = JSON.parse(tape.slice(tape.lastIndexOf('\n') + 1));
    await write(join(destination, 'paper-pilot.json'), document({ quotes, market: 'SOL-PERP', source: 'paper', endedAt: last.at,
      quoteLifecycleSha256: lifecycleReceipt.quoteLifecycleSha256, ...receipt }));
  }
  console.log(JSON.stringify(receipt));
}

try {
  const [mode, input, output, ...extra] = process.argv.slice(2);
  if (!input || !output || extra.length || !['replay', 'shadow', 'paper', 'paper-replay'].includes(mode)) {
    throw new Error('Usage: npm run maker -- <shadow|paper> <seconds> <new-folder> | <replay|paper-replay> <recorded-folder> <new-folder>');
  }
  const destination = resolve(output);
  const live = mode === 'shadow' || mode === 'paper';
  const duration = live ? Number(input) : 0;
  if (live && (!Number.isSafeInteger(duration) || duration < 15 || duration > 900)) {
    throw new Error('Choose a shadow duration between 15 and 900 seconds.');
  }
  const source = resolve(input);
  const normalized = !live ? await readFile(join(source, eventsName), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  }) : undefined;
  const original: MakerLock = normalized === undefined
    ? { policy: makerPolicy, rules: await readRecordedReplayRules(), ...(live && { lockedAt: Date.now() }) }
    : readMakerLock(await readFile(join(source, lockName), 'utf8'));
  const lock = mode === 'paper' || mode === 'paper-replay' ? { ...original, policy: paperPilotPolicy } : original;
  const run = startMakerRun(lock);
  await mkdir(dirname(destination), { recursive: true });
  await mkdir(destination, { mode: 0o700 });
  await write(join(destination, lockName), document(lock));
  const events = live ? await capture(destination, run, duration) : normalized ?? await importRecorded(source);
  if (!live) {
    replayMakerEvents(events, run);
    await write(join(destination, eventsName), events);
  }
  await finish(destination, events, lock, run);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Phoenix maker shadow failed.');
  process.exitCode = 1;
}
