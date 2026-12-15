import { capturePhoenixBasis } from './phoenix-basis.ts';
import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { CrossVenuePerpContext, ThesisTrial } from '@market-reps/arena-contract';
import { document, sha256 } from '@market-reps/execution';
import { readPublishedFunding } from '@market-reps/execution/phoenix';
import { capturePhoenixTape } from '@market-reps/execution/phoenix/tape';
import { directionalEventsFile, directionalLockFile, openDirectionalPaperRun, parseDirectionalPackets } from './directional-run.ts';
import { lockDirectionalShadow } from './directional-shadow.ts';
import type { DirectionalShadowInput, DirectionalShadowLock } from './directional-shadow.ts';

type Run = ReturnType<typeof openDirectionalPaperRun>;
type Artifacts = ReturnType<Run['finish']>;

async function publish(folder: string, name: string, contents: string) {
  const path = join(folder, name);
  const temp = path + '.' + randomUUID();
  await writeFile(temp, contents, { flag: 'wx', mode: 0o600, flush: true });
  try { await link(temp, path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || await readFile(path, 'utf8') !== contents) throw error;
  } finally { await unlink(temp); }
}

async function createDirectory(folder: string, lock: DirectionalShadowLock) {
  await mkdir(dirname(folder), { recursive: true });
  await mkdir(folder, { mode: 0o700 });
  await publish(folder, directionalLockFile, document(lock));
}

async function readLock(folder: string) {
  const raw = await readFile(join(folder, directionalLockFile), 'utf8');
  const lock = JSON.parse(raw) as DirectionalShadowLock;
  if (raw !== document(lock)) throw new Error('Directional lock is not canonical.');
  return lock;
}

async function capture(run: Run, lock: DirectionalShadowLock, folder: string, resumed: boolean) {
  const rules = (JSON.parse(lock.sourceJson) as ThesisTrial).execution!.marketRules!;
  const published = new Map<number, string>();
  const hourMs = 3_600_000;
  let hourCovered = -1;
  for (const { event } of run.packets()) {
    if (event.kind !== 'funding') continue;
    published.set(event.effectiveAt, event.rateQuoteLotsPerBaseLot);
    hourCovered = Math.max(hourCovered, Math.floor(event.effectiveAt / hourMs));
  }
  if (resumed) run.record({ kind: 'book-gap' }, run.last?.receivedAt ?? lock.startedAt);
  if (Date.now() >= lock.throughAt) {
    run.record({ kind: 'end' }, lock.throughAt);
    return;
  }
  const tape = resumed ? `phoenix-resume-${run.saved}.ndjson` : 'phoenix.ndjson';
  const stop = new AbortController();
  let failure: unknown;
  function record(event: DirectionalShadowInput, at = Date.now()) {
    if (failure) return;
    try { run.record(event, Math.min(lock.throughAt, at)); }
    catch (error) { failure = error; stop.abort(); }
  }

  async function observeFunding() {
    while (!stop.signal.aborted) {
      const now = Math.min(Date.now(), lock.throughAt);
      const hour = Math.floor(now / hourMs);
      if (hourCovered < hour) {
        try {
          for (const point of await readPublishedFunding(rules, (hour - 2) * hourMs, now, stop.signal)) {
            if (stop.signal.aborted) return;
            const rate = String(point.fundingQuoteLotsPerBaseLot);
            const previous = published.get(point.at);
            if (previous !== undefined && previous !== rate) throw new Error('Phoenix revised a funding rate already on the directional tape.');
            if (previous === undefined) record({ kind: 'funding', effectiveAt: point.at, rateQuoteLotsPerBaseLot: rate });
            published.set(point.at, rate);
            hourCovered = Math.max(hourCovered, Math.floor(point.at / hourMs));
          }
        } catch (error) {
          if (!stop.signal.aborted) record({ kind: 'funding-gap', reason: error instanceof Error ? error.message.slice(0, 200) : 'Funding unavailable.' });
        }
      }
      try { await delay(hourCovered === hour ? Math.max(1_000, (hour + 1) * hourMs - Date.now()) : 30_000, undefined, { signal: stop.signal }); }
      catch (error) { if (!stop.signal.aborted) throw error; }
    }
  }

  let complete = false;
  const metrics = new Set(lock.protocol === 'v0cap-phoenix-directional-paper-v2'
    ? lock.signalGraph.nodes.flatMap(node => node.op === 'recorded-metric' ? [node.metric] : []) : []);
  const flow = metrics.has('taker_buy_share_pct') || metrics.has('taker_volume_usd');
  const suffix = resumed ? '-resume-' + run.saved : '';
  if ((metrics.has('cross_venue_basis_range_bps') || metrics.has('relative_perp_premium_bps')) && !run.packets().some(packet => packet.event.kind === 'cross-venue-context')) {
    const path = process.env.V0CAP_SHARED_PERP_CONTEXT;
    if (path) {
      const context = JSON.parse(await readFile(path, 'utf8')) as CrossVenuePerpContext & { market?: string };
      if (context.source !== 'CoinGecko' || !Number.isSafeInteger(context.receivedAt) || context.receivedAt > Date.now() ||
          (context.market ?? 'SOL-PERP') !== rules.symbol + '-PERP' ||
          (context.status !== 'unavailable' && (context.status !== 'available' || !Array.isArray(context.venues)))) throw new Error('Invalid shared CoinGecko snapshot.');
      record({ kind: 'cross-venue-context', market: rules.symbol + '-PERP', context });
    }
  }
  const basis = (metrics.has('mark_to_index_basis_bps') || metrics.has('relative_perp_premium_bps')) && capturePhoenixBasis(join(folder, 'basis' + suffix + '.ndjson'),
    Math.max(1, lock.throughAt - Date.now()), stop.signal, rules.symbol, frame => {
      if (frame.receivedAt <= lock.throughAt) record({ kind: 'perp-basis', frame }, frame.receivedAt);
    }).catch(error => { failure = error; stop.abort(); });
  const timer = setInterval(() => record({ kind: 'timer' }), 250);
  const funding = observeFunding();
  try {
    await capturePhoenixTape(join(folder, tape), Math.max(1, lock.throughAt - Date.now()), stop.signal, true, flow ? join(folder, 'flow' + suffix + '.ndjson') : undefined,
      { book(frame) {
        if (frame.receivedAt > lock.throughAt && frame.kind !== 'end') return;
        if (frame.kind === 'book') {
          const { kind, receivedAt, offsetMs, sequence, ...book } = frame;
          record({ kind, book }, receivedAt);
        } else if (frame.kind === 'gap') record({ kind: 'book-gap' }, frame.receivedAt);
        else complete = frame.reason === 'duration';
      }, fills(frame) {
        if (frame.receivedAt <= lock.throughAt) record({ kind: 'perp-flow', frame }, frame.receivedAt);
      } }, rules.symbol);
  } finally {
    clearInterval(timer);
    stop.abort();
    await Promise.all([funding, basis]);
  }
  if (failure) throw failure;
  if (!complete) throw new Error('Phoenix capture was interrupted. Resume from the saved directional run.');
  run.record({ kind: 'end' }, lock.throughAt);
}

async function continueRecorded(run: Run, lock: DirectionalShadowLock, source: string) {
  const [originalLock, raw, receipt] = await Promise.all([readLock(source), readFile(join(source, directionalEventsFile), 'utf8'),
    readFile(join(source, 'receipt.json'), 'utf8').then(value => JSON.parse(value) as { inputSha256?: string; lockSha256?: string })]);
  if (document(originalLock) !== document(lock)) throw new Error('Recorded continuation uses a different directional lock.');
  if (receipt.inputSha256 !== sha256(raw) || receipt.lockSha256 !== sha256(document(lock))) {
    throw new Error('Recorded continuation does not match its original receipt.');
  }
  const input = parseDirectionalPackets(raw);
  const saved = run.packets();
  if (saved.length > input.length || saved.some((packet, i) => document(packet) !== document(input[i]))) {
    throw new Error('Recorded continuation does not match the saved event prefix.');
  }
  for (const packet of input.slice(saved.length)) run.append(packet);
}

async function compareArtifacts(artifacts: Artifacts, source: string) {
  for (const [name, contents] of Object.entries(artifacts)) {
    if (await readFile(join(source, name), 'utf8') !== contents) throw new Error('Directional replay differs from shadow in ' + name + '.');
  }
}

async function finish(folder: string, lock: DirectionalShadowLock, resumed: boolean, source?: string) {
  const run = openDirectionalPaperRun(folder, lock);
  const resumedAfter = run.saved;
  try {
    if (source !== undefined) await continueRecorded(run, lock, source);
    else if (run.last?.event.kind !== 'end') await capture(run, lock, folder, resumed);
    const result = run.finish();
    if (source !== undefined) await compareArtifacts(result, source);
    await Promise.all(Object.entries(result).map(([name, contents]) => publish(folder, name, contents)));
    return document({ ...JSON.parse(result['receipt.json']), ...(resumed && { resumedAfterSequence: resumedAfter }),
      ...(source !== undefined && { parity: 'byte-for-byte' }) });
  } finally { run.close(); }
}

try {
  const [mode, ...args] = process.argv.slice(2);
  let result: string;
  if (mode === 'shadow' && args.length === 3) {
    const [archive, seconds, folder] = args;
    const trial = JSON.parse(await readFile(archive, 'utf8')) as ThesisTrial;
    const now = Date.now();
    if (trial.status === 'recording' && (now < trial.lockedAt || now >= trial.endsAt)) {
      throw new Error('The new paper round must be inside its locked capture window.');
    }
    const startedAt = trial.status === 'recording' ? trial.lockedAt : now;
    const lock = lockDirectionalShadow(trial, startedAt, Number(seconds) * 1_000);
    await createDirectory(folder, lock);
    result = await finish(folder, lock, false);
  } else if (mode === 'replay' && args.length === 2) {
    const [source, folder] = args;
    const lock = await readLock(source);
    await createDirectory(folder, lock);
    result = await finish(folder, lock, false, source);
  } else if (mode === 'resume' && (args.length === 1 || args.length === 2)) {
    const [folder, source] = args;
    result = await finish(folder, await readLock(folder), true, source);
  } else throw new Error('Usage: npm run execution:directional -- shadow <round> <seconds> <folder> | replay <shadow-folder> <folder> | resume <folder> [shadow-folder]');
  console.log(result.trimEnd());
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Directional paper run failed.');
  process.exitCode = 1;
}
