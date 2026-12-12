import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, fsyncSync, openSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { document } from './artifacts.ts';
import { sha256 } from './order-evidence.ts';
import { capturePhoenixTape } from './phoenix/capture.ts';
import { readPublishedFunding } from './phoenix/funding.ts';
import { bookEvent, fillsEvent } from './phoenix/maker-input.ts';
import type { MakerEvent } from './phoenix/maker-runtime.ts';
import { lockPaperStream, startPaperStream } from './phoenix/paper-loop.ts';
import type { PaperEvent, PaperPacket, PaperStreamLock } from './phoenix/paper-loop.ts';
import { fetchPhoenixMarketRules } from './phoenix/rules.ts';

const lockFile = 'stream-lock.json';
const tapeFile = 'events.ndjson';
const hourMs = 3_600_000;
const write = (file: string, contents: string) => writeFile(file, contents, { flag: 'wx', mode: 0o600, flush: true });

async function createDirectory(path: string) {
  await mkdir(dirname(path), { recursive: true });
  await mkdir(path, { mode: 0o700 });
}

function artifacts(run: ReturnType<ReturnType<typeof startPaperStream>['finish']>) {
  return [
    ['decisions.ndjson', run.decisions], ['order-intents.ndjson', run.intents], ['account-events.ndjson', run.accountEvents],
    ['funding.ndjson', run.funding], ['receipt.json', document(run.receipt)],
  ] as const;
}

async function shadow(symbol: string, seconds: number, output: string, authority?: string) {
  const rules = await fetchPhoenixMarketRules(symbol);
  const lock = lockPaperStream(rules, Date.now());
  const run = startPaperStream(lock);
  await createDirectory(output);
  await write(join(output, lockFile), document(lock));
  const tape = openSync(join(output, tapeFile), 'wx', 0o600);
  const stop = new AbortController();
  const digest = createHash('sha256');
  let captureError: unknown;

  function writePacket(packet: PaperPacket) {
    const line = document(packet);
    appendFileSync(tape, line);
    digest.update(line);
    return run.ingest(packet);
  }

  function dispatch(event: PaperEvent, at = Date.now()) {
    const packet = run.next(event, at);
    if (event.kind === 'market') packet.event = { kind: 'market', update: { ...event.update, at: packet.receivedAt } };
    for (const update of writePacket(packet)) {
      writePacket(run.next({ kind: 'account', source: 'paper', update }, packet.receivedAt));
    }
  }

  function market(update: MakerEvent | undefined) {
    if (update) dispatch({ kind: 'market', update }, update.at);
  }

  function recoverableDispatch(event: PaperEvent, receivedAt?: number) {
    try { dispatch(event, receivedAt); }
    catch (error) {
      captureError = error;
      stop.abort();
    }
  }

  async function recordFunding() {
    const published = new Map<number, string>();
    let lastPublishedHour = -1;
    while (!stop.signal.aborted) {
      const through = Date.now();
      const hour = Math.floor(through / hourMs);
      if (lastPublishedHour < hour) {
        try {
          const points = await readPublishedFunding(rules, (hour - 3) * hourMs, through, stop.signal);
          for (const point of points) {
            if (stop.signal.aborted) return;
            const event = { kind: 'funding' as const, effectiveAt: point.at,
              rateQuoteLotsPerBaseLot: String(point.fundingQuoteLotsPerBaseLot), markPriceUsd: point.markPriceUsd,
              hourlyRatePercent: point.hourlyRatePercent };
            const encoded = document(event);
            const previous = published.get(point.at);
            if (previous === encoded) continue;
            if (previous) throw new Error('Phoenix revised a funding observation already on tape.');
            recoverableDispatch(event);
            published.set(point.at, encoded);
            lastPublishedHour = Math.max(lastPublishedHour, Math.floor(point.at / hourMs));
          }
        } catch (error) {
          if (!stop.signal.aborted) recoverableDispatch({ kind: 'funding-gap',
            reason: error instanceof Error ? error.message.slice(0, 200) : 'Phoenix funding is unavailable.' });
        }
      }
      const nextPoll = lastPublishedHour === hour ? Math.max(1_000, (hour + 1) * hourMs - Date.now() + 1_000) : 30_000;
      try { await delay(nextPoll, undefined, { signal: stop.signal }); }
      catch (error) { if (!stop.signal.aborted) throw error; }
    }
  }

  const funding = recordFunding();
  const timer = setInterval(() => recoverableDispatch({ kind: 'market', update: { kind: 'timer', at: Date.now() } }), 250);
  try {
    try {
      await capturePhoenixTape(join(output, 'phoenix.ndjson'), seconds * 1_000, stop.signal, true, join(output, 'phoenix-live-fills.ndjson'),
        { book: event => market(bookEvent(event)), fills: event => market(fillsEvent(event)) }, symbol, authority ? {
          authority,
          onState(message, receivedAt) {
            const { messageType, slot } = message;
            if ((messageType === 'snapshot' || messageType === 'delta') && typeof slot === 'number') {
              dispatch({ kind: 'account', source: 'phoenix', state: messageType, slot, digest: sha256(document(message)) }, receivedAt);
            }
          },
        } : undefined);
    } finally {
      clearInterval(timer);
      stop.abort();
      await funding;
    }
    if (captureError) throw captureError;
    dispatch({ kind: 'market', update: { kind: 'end', at: 0 } });
    fsyncSync(tape);
  } finally {
    closeSync(tape);
  }
  const result = run.finish(digest.digest('hex'));
  for (const [file, contents] of artifacts(result)) await write(join(output, file), contents);
  return result.receipt;
}

async function replay(source: string, output: string) {
  const [raw, input] = await Promise.all([readFile(join(source, lockFile), 'utf8'), readFile(join(source, tapeFile), 'utf8')]);
  const lock = JSON.parse(raw) as PaperStreamLock;
  if (raw !== document(lock)) throw new Error('The paper stream lock is not canonical.');
  const run = startPaperStream(lock);
  for (const line of input.trimEnd().split('\n')) run.ingest(JSON.parse(line));
  const result = run.finish(sha256(input));
  for (const [file, contents] of artifacts(result)) {
    if (await readFile(join(source, file), 'utf8') !== contents) throw new Error('Replay differs from shadow evidence in ' + file + '.');
  }
  await createDirectory(output);
  await write(join(output, lockFile), raw);
  await write(join(output, tapeFile), input);
  for (const [file, contents] of artifacts(result)) await write(join(output, file), contents);
  return { ...result.receipt, parity: 'byte-for-byte' };
}

try {
  const { positionals: [mode, ...args], values } = parseArgs({ allowPositionals: true, options: { 'observe-account': { type: 'string' } } });
  const account = values['observe-account'];
  if (mode === 'shadow' && args.length === 3) {
    const [symbol, duration, output] = args;
    const seconds = Number(duration);
    if (!Number.isSafeInteger(seconds) || seconds < 15 || seconds > 900) throw new Error('Choose a shadow duration of 15 to 900 seconds.');
    if (account !== undefined && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(account)) throw new Error('Choose a public Phoenix wallet authority.');
    console.log(document(await shadow(symbol.toUpperCase(), seconds, resolve(output), account)).trimEnd());
  } else if (mode === 'replay' && args.length === 2 && account === undefined) {
    console.log(document(await replay(resolve(args[0]), resolve(args[1]))).trimEnd());
  } else throw new Error('Usage: npm run execution:paper -- shadow <symbol> <seconds> <new-folder> [--observe-account <public-authority>] | replay <shadow-folder> <new-folder>');
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Phoenix paper stream failed.');
  process.exitCode = 1;
}
