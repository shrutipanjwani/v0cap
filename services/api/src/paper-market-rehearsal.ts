import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { address } from '@solana/kit';
import { OrderFlags, PHOENIX_PROGRAM_ADDRESS, Side } from '@ellipsis-labs/rise';
import { clientOrderId, createOrderJournal, document, openOrderJournal, paperQuoteOutcomes, sha256 } from '@market-reps/execution';
import type { OrderJournal, OrderJournalEvent } from '@market-reps/execution';
import { bookEvent, createMakerShadow, fillsEvent, marketPaperPilotPolicy, visibleDepth } from '@market-reps/execution/phoenix';
import { paperMarketBlocker, readOrderedPhoenixMarket, validatePhoenixReplayRules } from '@market-reps/execution/phoenix/tape';
import type { PhoenixInstrumentConfig, PhoenixReplayRules, TapeEvent } from '@market-reps/execution/phoenix/tape';
import { estimatedTradingFee, pilotClosePacket, pilotMarketUnits, pilotOrderPackets } from './phoenix-pilot-orders.ts';

const [folder, output] = process.argv.slice(2);
if (!folder || !output) throw new Error('Supply a recorded Phoenix round directory and an output JSON file.');
const rules: PhoenixReplayRules & PhoenixInstrumentConfig & { marketPubkey: string; makerFee: number; isolatedOnly: boolean } =
  JSON.parse(await readFile(join(folder, 'phoenix-market-rules.json'), 'utf8'));
validatePhoenixReplayRules(rules);
const blocker = paperMarketBlocker(rules);
if (blocker || rules.isolatedOnly !== false) throw new Error(blocker ?? 'Cross-margin rehearsal requires a cross-margin market.');
const spec = { network: 'solana-mainnet', program: PHOENIX_PROGRAM_ADDRESS, margin: 'cross', source: rules.source, symbol: rules.symbol, marketPubkey: address(rules.marketPubkey), tickSize: rules.tickSize,
  baseLotsDecimals: rules.baseLotsDecimals, makerFee: rules.makerFee, takerFee: rules.takerFee, capturedAt: rules.capturedAt };
const policy = marketPaperPilotPolicy;
const namespace = sha256(document({ spec, policy }));
const shadow = createMakerShadow(spec, namespace, policy, { gapsBeforeTimers: true });
let lastAt = 0;
const tape = await readOrderedPhoenixMarket(folder, spec.symbol, ({ event, receivedAt }) => {
  const packet = event.kind === 'timer' ? { kind: 'timer' as const, at: receivedAt } :
    event.kind === 'book' ? bookEvent(event.frame) : fillsEvent(event.frame);
  if (packet) shadow.ingest(packet);
  lastAt = receivedAt;
});
if (!tape || tape.header.startedAt < spec.capturedAt) throw new Error('Rehearsal needs an ordered tape recorded after the market specification.');
shadow.ingest({ kind: 'end', at: lastAt });
const { lifecycle } = shadow.finish();
const intents = lifecycle.filter(row => row.kind === 'intent');
const outcomes = paperQuoteOutcomes(lifecycle);
if (outcomes.length !== 2 || outcomes.some(row => row.acknowledgedAt === null)) throw new Error('No acknowledged paper quote pair to rehearse.');
const books = tape.books;
function bookAt(at: number) {
  let book: (typeof books)[number] | undefined;
  for (const frame of books) {
    if (frame.kind === 'header') continue;
    if (frame.receivedAt > at) break;
    book = frame;
  }
  if (book?.kind !== 'book' || at - book.receivedAt > policy.bookMaxAgeMs || !book.bids.length || !book.asks.length ||
      book.bids[0][0] >= book.asks[0][0]) throw new Error('No fresh two-sided recorded book for this step.');
  return book;
}
const reviewedAt = intents[0].at;
const reviewed = bookAt(reviewedAt);
const { scale, tick } = pilotMarketUnits(spec);
const expiry = BigInt(reviewed.slot + policy.orderLifetimeSlots);
const packets = pilotOrderPackets(intents, spec, expiry);
const quotes = packets.map((packet, index) => {
  const side = packet.side === Side.Bid ? 'buy' : 'sell';
  const price = packet.priceInTicks * tick;
  assert.deepEqual([side, String(packet.clientOrderId), String(price), String(packet.numBaseLots)],
    [intents[index].side, intents[index].clientOrderId, intents[index].limitPriceQuoteLotsPerSol, '1']);
  return { side, clientId: String(packet.clientOrderId), price: Number(price) / 1e6,
    notional: Number(price) / 1e6 / Number(scale), lots: String(packet.numBaseLots) };
});
const bid = intents.find(row => row.side === 'buy')!;
const ask = intents.find(row => row.side === 'sell')!;
const acknowledgedAt = Math.max(...outcomes.map(row => row.acknowledgedAt!));
const fillAt = acknowledgedAt + 1;
const cancelAt = fillAt + policy.orderLatencyMs;
const closeBook = bookAt(cancelAt);
const arrivalAt = cancelAt + policy.orderLatencyMs;
const arrival = bookAt(arrivalAt);
const closeId = clientOrderId(namespace + ':reduce', cancelAt, closeBook.slot, 'sell');
const temporary = await mkdtemp(join(tmpdir(), 'v0cap-paper-market-'));
const database = join(temporary, 'orders.sqlite');
const scope = namespace + ':' + tape.sha256;

function simulate(restart: boolean) {
  let durable = restart ? openOrderJournal(database, scope) : undefined;
  let journal: OrderJournal = durable ?? createOrderJournal();
  const trace: { label: string; event: OrderJournalEvent; position: string }[] = [];
  function apply(label: string, event: OrderJournalEvent) {
    journal.append([event]);
    trace.push({ label, event, position: String(journal.position) });
  }
  try {
    for (const intent of intents) apply('Review post-only quote', { kind: 'intent', orderId: intent.clientOrderId,
      eventId: intent.clientOrderId + ':intent', receivedAt: reviewedAt, side: intent.side,
      requestedBaseLots: intent.requestedBaseLots, limitPriceQuoteLotsPerUnit: intent.limitPriceQuoteLotsPerSol });
    outcomes.forEach((row, index) => apply('Paper acknowledgment', { kind: 'ack', orderId: row.clientOrderId,
      eventId: row.clientOrderId + ':ack', acceptedBaseLots: '1', venueOrderId: String(index + 1), receivedAt: row.acknowledgedAt! }));
    apply('Assume bid fills', { kind: 'fill', orderId: bid.clientOrderId, eventId: bid.clientOrderId + ':scenario-fill',
      receivedAt: fillAt, filledBaseLots: '1' });
    apply('Request ask cancellation', { kind: 'cancel-requested', orderId: ask.clientOrderId, eventId: ask.clientOrderId + ':cancel', receivedAt: fillAt });
    if (durable) {
      durable.close();
      durable = openOrderJournal(database, scope);
      journal = durable;
      assert.equal(journal.append([trace.at(-1)!.event]), 0);
    }
    apply('Release unfilled ask', { kind: 'cancelled', orderId: ask.clientOrderId, eventId: ask.clientOrderId + ':released',
      receivedAt: cancelAt, releasedBaseLots: '1' });
    const close = pilotClosePacket(journal.position, spec, closeBook.bids[0][0], closeBook.asks[0][0],
      BigInt(closeBook.slot + policy.orderLifetimeSlots), BigInt(closeId));
    assert.ok(close.orderFlags === OrderFlags.ReduceOnly && close.side === Side.Ask);
    const limit = close.priceInTicks! * tick;
    apply('Review reduce-only close', { kind: 'intent', orderId: closeId, eventId: closeId + ':intent', receivedAt: cancelAt,
      requestedBaseLots: String(close.numBaseLots), side: 'sell', limitPriceQuoteLotsPerUnit: String(limit) });
    const depth = visibleDepth(arrival.bids, limit, tick, 'sell', spec);
    const matchingPrice = [...depth].find(([, lots]) => lots >= close.numBaseLots)?.[0];
    const filled = matchingPrice !== undefined && BigInt(arrival.slot) <= close.lastValidSlot!;
    if (filled) {
      apply('Acknowledge close', { kind: 'ack', orderId: closeId, eventId: closeId + ':ack', receivedAt: arrivalAt, acceptedBaseLots: '1' });
      apply('Close against recorded bid', { kind: 'fill', orderId: closeId, eventId: closeId + ':fill', receivedAt: arrivalAt, filledBaseLots: '1' });
    } else apply('Close missed its limit', { kind: 'rejected', orderId: closeId, eventId: closeId + ':unfilled', receivedAt: arrivalAt });
    return { trace, final: journal.snapshot(), closePrice: filled ? Number(matchingPrice) / 1e6 : null,
      makerFee: estimatedTradingFee(bid.limitPriceQuoteLotsPerSol, spec.makerFee, spec),
      closeFee: filled ? estimatedTradingFee(String(matchingPrice), spec.takerFee, spec) : 0 };
  } finally { durable?.close(); }
}
const scenario = simulate(false);
try {
  assert.deepEqual(simulate(true), scenario);
  const restored = openOrderJournal(database, scope);
  try { assert.deepEqual(restored.snapshot(), scenario.final); } finally { restored.close(); }
} finally { await rm(temporary, { recursive: true }); }
function frame(book: Extract<TapeEvent, {kind: 'book'}>) {
  return { receivedAt: book.receivedAt, slot: book.slot, bids: book.bids.slice(0, 5), asks: book.asks.slice(0, 5) };
}
const slots = new Map<number, ReturnType<typeof frame>>();
function captureFrame(at: number) {
  const row = frame(bookAt(at));
  slots.set(row.receivedAt, row);
  return row.receivedAt;
}
const observedEvents = lifecycle.map(event => ({ event, bookAt: captureFrame(event.at) }));
const scenarioBooks = scenario.trace.map(step => captureFrame(step.event.receivedAt));
const receipt = { version: 1, mode: 'paper', spec, policy: policy.version, capUsd: policy.maxQuoteNotionalUsdc,
  tapeHash: tape.sha256, lockHash: namespace, journalHash: sha256(document(scenario.final)), replayHash: sha256(document(scenario)),
  reviewedAt, quotes, outcomes, scenario, observedEvents, scenarioBooks, books: [...slots.values()],
  maxBookAgeMs: policy.bookMaxAgeMs, quoteLifetimeSlot: String(expiry) };
const capAtoms = BigInt(policy.maxQuoteNotionalUsdc) * 1_000_000n * scale;
const overCapPrice = (capAtoms / tick + 1n) * tick;
assert.throws(() => pilotOrderPackets(intents.map(row => ({ ...row, limitPriceQuoteLotsPerSol: String(overCapPrice) })), spec, expiry), /exceeds your/);
await writeFile(output, JSON.stringify(receipt, null, 2) + '\n');
console.log(document({ market: spec.symbol, modeledFills: outcomes.map(row => row.filledBaseLots), position: scenario.final.positionBaseLots,
  journalHash: receipt.journalHash, replayHash: receipt.replayHash, restarted: true }));
