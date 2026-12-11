import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { BOOK_TAPE_FORMAT, BOOK_TAPE_MARKET, readBookTape } from './book-tape.ts';
import type { ReplayMarketRules } from '@market-reps/arena-contract';
import { makerLifecycleProtocol, makerLifecycleReceipt, paperQuoteOutcomes, sha256 } from './maker-order-evidence.ts';
import { createMakerShadow, paperPilotPolicy, parseMakerEvent } from './phoenix-maker.ts';
import type { MakerEvent, MakerQueueModel } from './phoenix-maker.ts';
import { document, ndjson } from './replay-artifact.ts';

const models = ['displayed-depth', 'zero-queue', 'trade-through'] as const satisfies readonly MakerQueueModel[];

try {
  const [source, output, seconds, ...extra] = process.argv.slice(2);
  const windowSeconds = Number(seconds);
  if (!source || !output || !Number.isSafeInteger(windowSeconds) || windowSeconds < 15 || windowSeconds > 900 || extra.length) {
    throw new Error('Usage: npm run maker:study -- <completed-paper-capture> <new-output-folder> <window-seconds>');
  }
  const [input, lockRaw, sourceReceiptRaw, pairedReceiptRaw] = await Promise.all(
    ['maker-events.ndjson', 'maker-lock.json', 'receipt.json', makerLifecycleReceipt].map(file => readFile(join(source, file), 'utf8')),
  );
  const lock = JSON.parse(lockRaw) as { rules: ReplayMarketRules; policy: typeof paperPilotPolicy };
  const sourceReceipt = JSON.parse(sourceReceiptRaw);
  const pairedReceipt = JSON.parse(pairedReceiptRaw);
  const inputSha256 = sha256(input);
  const lockSha256 = sha256(lockRaw);
  if (document(lock.policy) !== document(paperPilotPolicy) || sourceReceipt.policySha256 !== lockSha256 ||
      sourceReceipt.inputSha256 !== inputSha256 || pairedReceipt.inputSha256 !== inputSha256 ||
      pairedReceipt.protocol !== makerLifecycleProtocol || pairedReceipt.decisionSha256 !== sourceReceipt.decisionSha256) {
    throw new Error('The queue study needs a completed, sealed paper capture with the locked pilot rules.');
  }
  const events = input.trimEnd().split('\n').map(parseMakerEvent);
  const end = events.pop();
  if (!end || end.kind !== 'end' || events.some((row, index) => row.kind === 'end' || !Number.isSafeInteger(row.at) ||
      row.at <= 0 || row.at > end.at || (index > 0 && row.at < events[index - 1].at))) throw new Error('The paper market tape is incomplete.');
  const bookTape = readBookTape(join(source, 'phoenix.ndjson'));
  const header = await bookTape.next();
  await bookTape.return(undefined);
  if (header.done || header.value.kind !== 'header' || header.value.format !== BOOK_TAPE_FORMAT ||
      header.value.symbol !== BOOK_TAPE_MARKET) throw new Error('The paper capture is missing its SOL market start.');
  const startAt = header.value.startedAt;
  const windowMs = windowSeconds * 1_000;
  const windowCount = Math.floor(Math.min(end.at - startAt, header.value.durationMs) / windowMs);
  if (windowCount < 1 || windowCount > 60) throw new Error('Choose a window size that divides the paper tape into 1 to 60 complete rounds.');

  const orderLedger: unknown[] = [];
  const decisionLedger: unknown[] = [];
  const printLedger: unknown[] = [];
  const windows = Array.from({ length: windowCount }, (_, index) => {
    const from = startAt + index * windowMs;
    const to = from + windowMs;
    const round = index + 1;
    const tape = events.filter(event => event.at < to);
    const evidence = tape.filter(event => event.at >= from);
    const runs = models.map(model => {
      const run = createMakerShadow(lock.rules, lockSha256, lock.policy, { queueModel: model, quoteNotBefore: from });
      for (const row of tape) run.ingest(row);
      const stop: MakerEvent = { kind: 'end', at: to };
      run.ingest(stop);
      const { decisions, lifecycle, observed, stats } = run.finish();
      orderLedger.push({ round, model, lifecycle });
      decisionLedger.push({ round, model, decisions });
      printLedger.push({ round, model, observed });
      const quotes = paperQuoteOutcomes(lifecycle);
      const expired = quotes.filter(quote => quote.endedReason === 'expired');
      return { model, quotes, filledBaseLots: stats.modeledFillBaseLots, expiredOrders: expired.length,
        expiredBaseLots: expired.reduce((total, quote) => total + BigInt(quote.unfilledBaseLots ?? '0'), 0n).toString(),
        endingInventoryBaseLots: stats.endingInventoryBaseLots, peakAbsoluteInventoryBaseLots: stats.maxAbsoluteInventoryBaseLots,
        atPricePrints: stats.atPricePrints, throughPrints: stats.throughPrints, ambiguousTiming: stats.ambiguousTiming,
        unsupportedPrints: stats.unsupportedPrints, quoteLifecycleSha256: sha256(ndjson(lifecycle)) };
    });
    const intents = (quotes: (typeof runs)[number]['quotes']) => document(quotes.map(quote =>
      [quote.clientOrderId, quote.at, quote.side, quote.limitPriceQuoteLotsPerSol, quote.requestedBaseLots, quote.acknowledgedAt, quote.acceptedBaseLots]));
    if (runs.some(run => intents(run.quotes) !== intents(runs[0].quotes))) throw new Error('Queue scenarios produced different accepted quote terms.');
    return { round, from, to, publicPrints: evidence.reduce((total, event) => total + (event.kind === 'fills' ? event.fills.length : 0), 0),
      bookEvents: evidence.filter(event => event.kind === 'book').length, bookGaps: evidence.filter(event => event.kind === 'book-gap').length,
      fillGaps: evidence.filter(event => event.kind === 'fill-gap').length, runs };
  });
  const totals = models.map((model, index) => ({
    model,
    filledBaseLots: windows.reduce((total, window) => total + BigInt(window.runs[index].filledBaseLots), 0n).toString(),
    expiredOrders: windows.reduce((total, window) => total + window.runs[index].expiredOrders, 0),
    expiredBaseLots: windows.reduce((total, window) => total + BigInt(window.runs[index].expiredBaseLots), 0n).toString(),
  }));
  const ledgers = [
    ['study-lifecycle.ndjson', ndjson(orderLedger)],
    ['study-decisions.ndjson', ndjson(decisionLedger)],
    ['study-prints.ndjson', ndjson(printLedger)],
  ] as const;
  const study = { protocol: 'v0cap-paper-queue-study-v1', source: 'paper', market: 'SOL-PERP', inputSha256, lockSha256,
    windowSeconds, startAt, endedAt: windows.at(-1)!.to, limits: { quoteBaseLots: lock.policy.quoteBaseLots,
      maxInventoryBaseLots: lock.policy.maxInventoryBaseLots, maxQuoteNotionalUsdc: lock.policy.maxQuoteNotionalUsdc,
      orderLifetimeSlots: lock.policy.orderLifetimeSlots }, totals, windows,
    ledgers: Object.fromEntries(ledgers.map(([name, content]) => [name, sha256(content)])) };
  const destination = resolve(output);
  await mkdir(dirname(destination), { recursive: true });
  await mkdir(destination, { mode: 0o700 });
  const write = (name: string, content: string) => writeFile(join(destination, name), content, { mode: 0o600, flag: 'wx', flush: true });
  await Promise.all(ledgers.map(([name, content]) => write(name, content)));
  await write('paper-study.json', document(study));
  console.log(JSON.stringify({ windowCount, windowSeconds, totals, inputSha256, resultSha256: sha256(document(study)) }));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'The paper queue study failed.');
  process.exitCode = 1;
}
