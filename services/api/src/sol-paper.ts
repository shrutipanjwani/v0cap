import { readFile, writeFile } from 'node:fs/promises';
import { document, sha256 } from '@market-reps/execution';
import { parseDirectionalPackets } from './directional-run.ts';
import { feeRateToMicro } from '@ellipsis-labs/rise';
import { fillDisplayedDepth, visibleDepth } from '@market-reps/execution/phoenix';
import { capturePhoenixTape, fetchPhoenixMarketRules } from '@market-reps/execution/phoenix/tape';
import { readPublishedFunding } from '@market-reps/execution/phoenix';
import type { BookSnapshot } from '@market-reps/execution/phoenix/tape';
import type { SolInput, SolOrder, SolProgram } from '@market-reps/execution/phoenix/sol-program';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { openSolSession, replaySolSession, type FrozenSol } from './sol-session.ts';

export function matchSolPaper(order: SolOrder, program: SolProgram, book: BookSnapshot, before: bigint): Extract<SolInput, { kind: 'settlement' }> {
  const scale = 10n ** BigInt(program.baseLotsDecimals);
  const side = order.leg === 'entry' ? 'buy' : 'sell';
  const depth = visibleDepth(side === 'buy' ? book.asks : book.bids, BigInt(order.limitPriceQuoteLotsPerUnit),
    BigInt(program.tickSize) * scale, side, program);
  const { filled, turnover, fee } = fillDisplayedDepth(depth, BigInt(order.requestedBaseLots), scale, BigInt(feeRateToMicro(program.takerFee)));
  return { kind: 'settlement', clientOrderId: order.clientOrderId, filledBaseLots: String(filled),
    positionBaseLots: String(before + (side === 'buy' ? filled : -filled)), quoteLots: String(turnover), feeQuoteLots: String(fee) };
}

export function recordSolPaperBook(run: ReturnType<typeof openSolSession>, program: SolProgram, book: BookSnapshot, at: number) {
  const order = run.record({kind:'book',book},at);
  if (order) run.record(matchSolPaper(order,program,book,BigInt(run.state().positionBaseLots)),at,'displayed-depth');
}

export async function captureSolSession(artifact: FrozenSol, folder: string, seconds: number, session: string, wallet?: string, signal?: AbortSignal) {
  if (!Number.isSafeInteger(seconds) || seconds < 20 || seconds > 900) throw new Error('Select a 20 to 900 second paper session.');
  const rules = await fetchPhoenixMarketRules('SOL');
  const { program } = artifact.manifest;
  if (rules.tickSize !== program.tickSize || rules.baseLotsDecimals !== program.baseLotsDecimals || rules.takerFee !== program.takerFee)
    throw new Error('Live market terms differ from the freeze.');
  const venue = wallet ? await (await import('./phoenix-pilot-venue.ts')).createPilotVenue(wallet) : undefined;
  if (venue) await Promise.all([venue.reviewAccount(0n), venue.prepareDirectionalMetadata()]);
  const startedAt = Date.now();
  const run = openSolSession(join(folder, 'session.sqlite'), artifact, session, startedAt, venue ? 'phoenix-prepare/' + wallet : 'phoenix-paper');
  const stop = new AbortController();
  let fundingThrough = -Infinity;
  let fundingError: string | undefined;
  async function pollFunding() {
    while (!stop.signal.aborted) {
      const now = Date.now();
      if (Math.floor(fundingThrough / 3_600_000) < Math.floor(now / 3_600_000)) {
        try {
          const points = await readPublishedFunding(rules, now - 7_200_000, now, stop.signal);
          for (const point of points) {
            if (point.at <= fundingThrough) continue;
            run.record({ kind: 'funding', effectiveAt: point.at, rateQuoteLotsPerBaseLot: String(point.fundingQuoteLotsPerBaseLot) }, Date.now());
            fundingThrough = point.at;
          }
          fundingError = undefined;
        } catch (error) {
          if (stop.signal.aborted) return;
          fundingError = error instanceof Error ? error.message : String(error);
          run.record({ kind: 'funding-gap' }, Date.now(), fundingError);
        }
      }
      await delay(15_000, undefined, { signal: stop.signal }).catch(() => {});
    }
  }
  let failure: unknown;
  const funding = pollFunding().catch(error => { failure = error; stop.abort(); });
  let prepare: Promise<void> | undefined;
  try {
    let books = 0;
    await capturePhoenixTape(join(folder, 'phoenix.ndjson'), seconds * 1000, signal ? AbortSignal.any([signal, stop.signal]) : stop.signal, true, undefined, {
      book(frame) {
        if (stop.signal.aborted) return;
        if (frame.kind === 'gap') { run.record({ kind: 'gap' }, frame.receivedAt); return; }
        if (frame.kind !== 'book') return;
        books++;
        if (!venue) { recordSolPaperBook(run,program,frame,frame.receivedAt); return; }
        const order = run.record({ kind: 'book', book: frame }, frame.receivedAt);
        if (!order) return;
        stop.abort();
        prepare = venue.prepareDirectional(order, program).then(unsigned => writeFile(join(folder, 'unsigned.json'),
          document({ artifact: artifact.digest, session, wallet, order, unsigned }), { flag: 'wx', mode: 0o600, flush: true }))
          .catch(error => { failure = error; });
      }, fills() {},
    }, 'SOL');
    await prepare;
    if (failure) throw failure;
    if (!books) throw new Error('No live Phoenix book samples reached the strategy.');
    return { books, fundingError, ...(venue && { prepared: Boolean(prepare) }), ...run.state() };
  } finally { stop.abort(); await funding; run.close(); }
}

export async function paperFromRecording(artifact: FrozenSol, directory: string, output: string) {
  const [raw, lockJson, receiptJson] = await Promise.all(['events.ndjson', 'directional-lock.json', 'receipt.json']
    .map(name => readFile(join(directory, name), 'utf8')));
  const receipt = JSON.parse(receiptJson);
  const lock = JSON.parse(lockJson);
  const terms = JSON.parse(lock.sourceJson).execution;
  const { program } = artifact.manifest;
  if (receipt.market !== program.market || terms.market !== program.market || terms.marketRules.symbol !== 'SOL' ||
      terms.marketRules.tickSize !== program.tickSize || terms.marketRules.baseLotsDecimals !== program.baseLotsDecimals ||
      terms.marketRules.takerFee !== program.takerFee || receipt.lockSha256 !== sha256(lockJson) || receipt.inputSha256 !== sha256(raw))
    throw new Error('Market terms or input digest disagree with the directional recording.');
  const run = openSolSession(join(output, 'session.sqlite'), artifact, receipt.inputSha256, lock.startedAt, 'recorded-phoenix-paper');
  let book: BookSnapshot | undefined;
  try {
    for (const { event, receivedAt } of parseDirectionalPackets(raw)) {
      if (event.kind === 'book') book = event.book;
      if (event.kind === 'book-gap') { book = undefined; run.record({ kind: 'gap' }, receivedAt); continue; }
      if (event.kind !== 'book' && event.kind !== 'funding' && event.kind !== 'funding-gap' && event.kind !== 'timer') continue;
      const input: SolInput = event.kind === 'book' || event.kind === 'funding' ? event : { kind: event.kind };
      const order = run.record(input, receivedAt);
      if (order && book) run.record(matchSolPaper(order, program, book, BigInt(run.state().positionBaseLots)), receivedAt, 'displayed-depth');
    }
    return replaySolSession(join(output, 'session.sqlite'), artifact);
  } finally { run.close(); }
}
