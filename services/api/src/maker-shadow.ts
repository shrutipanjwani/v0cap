import { appendFileSync, closeSync, fsyncSync, openSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { readBookTape } from './book-tape.ts';
import type { TapeEvent } from './book-tape.ts';
import { readRecordedReplayRules } from './fill-replay.ts';
import { makerLifecycleFile, makerLifecycleProtocol, makerLifecycleReceipt, paperQuoteOutcomes, sha256 as digest } from './maker-order-evidence.ts';
import { capturePhoenixTape } from './phoenix-capture.ts';
import { loadPhoenixLiveFills } from './phoenix-live-fills.ts';
import type { PhoenixLiveFillFrame } from './phoenix-live-fills.ts';
import { createMakerShadow, makerPolicy, paperPilotPolicy, parseMakerEvent } from './phoenix-maker.ts';
import type { MakerEvent } from './phoenix-maker.ts';
import { document, ndjson } from './replay-artifact.ts';

const write = (file: string, content: string) => writeFile(file, content, { flag: 'wx', mode: 0o600, flush: true });
const eventsName = 'maker-events.ndjson';
const lockName = 'maker-lock.json';
type Lock = { policy: typeof makerPolicy | typeof paperPilotPolicy; rules: Awaited<ReturnType<typeof readRecordedReplayRules>>; lockedAt?: number };

function bookEvent(event: TapeEvent): MakerEvent | undefined {
  if (event.kind === 'book') {
    const { kind, receivedAt, sequence, offsetMs, ...book } = event;
    return { kind, at: receivedAt, book };
  }
  if (event.kind === 'gap') return { kind: 'book-gap', at: event.receivedAt };
}

function fillsEvent(frame: PhoenixLiveFillFrame): MakerEvent | undefined {
  const at = frame.receivedAt;
  if (frame.kind === 'fills') return { kind: 'fills', at, fills: frame.fills };
  if (frame.kind === 'ready' || frame.kind === 'pulse') return { kind: frame.kind, at };
  if (frame.kind === 'gap') return { kind: 'fill-gap', at };
}

async function importRecorded(source: string, run: ReturnType<typeof createMakerShadow>) {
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
  for (const event of bounded) run.ingest(event);
  return ndjson(bounded);
}

async function capture(destination: string, run: ReturnType<typeof createMakerShadow>, duration: number) {
  const handle = openSync(join(destination, eventsName), 'wx', 0o600);
  function ingest(event: MakerEvent | undefined) {
    if (!event) return;
    run.ingest(event);
    appendFileSync(handle, document(event));
  }
  try {
    await capturePhoenixTape(join(destination, 'phoenix.ndjson'), duration * 1_000, undefined, true, join(destination, 'phoenix-live-fills.ndjson'), {
      book: row => ingest(bookEvent(row)),
      fills: row => ingest(fillsEvent(row)),
    });
    ingest({ kind: 'end', at: Date.now() });
    fsyncSync(handle);
  } finally { closeSync(handle); }
  return readFile(join(destination, eventsName), 'utf8');
}

async function finish(destination: string, input: string, lock: Lock, run: ReturnType<typeof createMakerShadow>) {
  const { decisions, observed, lifecycle, stats } = run.finish();
  const decisionLedger = ndjson(decisions);
  const publicFillComparison = ndjson(observed);
  const quoteLifecycle = ndjson(lifecycle);
  const receipt = { protocol: lock.policy.version, policySha256: digest(document(lock)), inputSha256: digest(input),
    decisionSha256: digest(decisionLedger), publicFillComparisonSha256: digest(publicFillComparison),
    observation: 'public-prints-vs-paper-quotes', ...stats };
  await Promise.all([
    write(join(destination, 'decisions.ndjson'), decisionLedger),
    write(join(destination, 'public-fill-comparison.ndjson'), publicFillComparison),
    write(join(destination, makerLifecycleFile), quoteLifecycle),
  ]);
  await write(join(destination, makerLifecycleReceipt), document({ protocol: makerLifecycleProtocol, inputSha256: receipt.inputSha256,
    decisionSha256: receipt.decisionSha256, quoteLifecycleSha256: digest(quoteLifecycle) }));
  await write(join(destination, 'receipt.json'), document(receipt));
  if (lock.policy.version === paperPilotPolicy.version) {
    const quotes = paperQuoteOutcomes(lifecycle);
    const tape = input.trimEnd();
    const last = JSON.parse(tape.slice(tape.lastIndexOf('\n') + 1));
    await write(join(destination, 'paper-pilot.json'), document({ quotes, market: 'SOL-PERP', source: 'paper', endedAt: last.at,
      quoteLifecycleSha256: digest(quoteLifecycle), ...receipt }));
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
  const original: Lock = normalized === undefined
    ? { policy: makerPolicy, rules: await readRecordedReplayRules(), ...(live && { lockedAt: Date.now() }) }
    : JSON.parse(await readFile(join(source, lockName), 'utf8'));
  const lock = mode === 'paper' || mode === 'paper-replay' ? { ...original, policy: paperPilotPolicy } : original;
  if (![document(makerPolicy), document(paperPilotPolicy)].includes(document(lock.policy))) throw new Error('This maker shadow policy version is unsupported.');
  const run = createMakerShadow(lock.rules, digest(document(lock)), lock.policy);
  await mkdir(dirname(destination), { recursive: true });
  await mkdir(destination, { mode: 0o700 });
  await write(join(destination, lockName), document(lock));
  const events = live ? await capture(destination, run, duration) : normalized ?? await importRecorded(source, run);
  if (!live) {
    if (normalized !== undefined) for (const line of events.trimEnd().split('\n')) run.ingest(parseMakerEvent(line));
    await write(join(destination, eventsName), events);
  }
  await finish(destination, events, lock, run);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Phoenix maker shadow failed.');
  process.exitCode = 1;
}
