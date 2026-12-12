import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OrderFlags, Side } from '@ellipsis-labs/rise';
import { document, openOrderJournal, sha256, type QuoteLifecycleEvent } from '@market-reps/execution';
import { decideMakerOrders, makerQuoter, parseMakerEvent, readMakerLock, startMakerRun, legacyPaperPilotPolicy, paperPilotPolicy } from '@market-reps/execution/phoenix';
import { accountProtocol, parseAccountEvidence, reconcileMakerOrders } from './phoenix-order-reconciliation.ts';
import { nextMakerPilotQuotes, recordPilotCancelRequest, recordPilotObservation, recordPilotPlacement } from './pilot-order-journal.ts';
import { recordCloseIntent, recordFinalClose } from './pilot-close.ts';
import { pilotClosePacket, pilotOrderPackets } from './phoenix-pilot-orders.ts';

async function verify(source: string, temporary: string, legacy = false) {
  const archived = readMakerLock(await readFile(join(source, 'maker-lock.json'), 'utf8'));
  assert.ok(archived.policy.version === legacyPaperPilotPolicy.version || archived.policy.version === paperPilotPolicy.version);
  const lock = { ...archived, policy: legacy ? legacyPaperPilotPolicy : paperPilotPolicy };
  const namespace = sha256(document(lock));
  const tape = await readFile(join(source, 'maker-events.ndjson'), 'utf8');
  const paper = startMakerRun(lock);
  const recorded = (await readFile(join(source, 'quote-lifecycle.ndjson'), 'utf8')).trim().split('\n')
    .map(line => JSON.parse(line) as QuoteLifecycleEvent).filter(row => row.kind === 'intent');
  const path = join(temporary, legacy ? 'legacy.sqlite' : 'pilot.sqlite');
  let pilot = openOrderJournal(path, 'offline-routing');
  try {
    for (const line of tape.trimEnd().split('\n')) {
      const event = parseMakerEvent(line);
      paper.ingest(event);
      if (event.kind !== 'book') continue;
      const orders = paper.lifecycleSince(0).filter(row => row.kind === 'intent');
      if (!orders.length) continue;
      const tick = BigInt(lock.rules.tickSize) * 10n ** BigInt(lock.rules.baseLotsDecimals);
      const intents = legacy ? decideMakerOrders(makerQuoter(tick, 5n, 5n), pilot, event.book, namespace, event.at)
        : nextMakerPilotQuotes(pilot, event.book, tick, namespace, event.at);
      assert.deepEqual(intents, orders);
      if (archived.policy.version === lock.policy.version) assert.deepEqual(intents, recorded);
      else assert.deepEqual(intents.map(row => [row.side, row.at, row.limitPriceQuoteLotsPerSol]),
        recorded.map(row => [row.side, row.at, row.limitPriceQuoteLotsPerSol]));
      const expiry = BigInt(event.book.slot + paperPilotPolicy.orderLifetimeSlots);
      if (legacy) assert.throws(() => pilotOrderPackets(intents, lock.rules, expiry));
      const packets = legacy ? [] : pilotOrderPackets(intents, lock.rules, expiry);
      assert.throws(() => pilotOrderPackets(intents.map(order => ({ ...order, requestedBaseLots: '2' })), lock.rules, expiry));
      packets.forEach((packet, i) => {
        assert.deepEqual([String(packet.clientOrderId), String(packet.priceInTicks * tick), String(packet.numBaseLots),
          packet.side === Side.Bid ? 'buy' : 'sell', packet.lastValidSlot, packet.slide, packet.cancelExisting],
        [orders[i].clientOrderId, orders[i].limitPriceQuoteLotsPerSol, orders[i].requestedBaseLots, orders[i].side, expiry, false, false]);
      });
      recordPilotPlacement(pilot, intents);
      const at = event.at + paperPilotPolicy.orderLatencyMs;
      paper.ingest({ kind: 'timer', at });
      const bid = intents.find(intent => intent.side === 'buy')!;
      const fillLots = legacy ? 2n : 1n;
      const fillQuoteLots = (BigInt(bid.limitPriceQuoteLotsPerSol) - tick) * fillLots / 100n;
      paper.ingest({ kind: 'fills', at: at + 2, fills: [{ eventAt: at + 1, instruction: 'PlaceMarketOrder',
        signature: 'offline-fill', takerBase: -Number(fillLots) / 100, takerQuote: Number(fillQuoteLots) / 1_000_000 }] });
      paper.ingest({ kind: 'end', at: at + 3 });
      const { lifecycle } = paper.finish();
      const identity = { market: 'SOL-PERP', inputSha256: sha256(tape), quoteLifecycleSha256: sha256(document(lifecycle)) };
      const venueOrder = (i: number) => ({ orderSequenceNumber: String(i + 1), side: intents[i].side,
        limitPriceQuoteLotsPerSol: intents[i].limitPriceQuoteLotsPerSol, slot: event.book.slot, slotIndex: 1, signature: '1'.repeat(64) });
      const events: unknown[] = intents.map((order, i) => ({ ...venueOrder(i), kind: 'ack', clientOrderId: order.clientOrderId,
        receivedAt: at, eventIndex: i, acceptedBaseLots: order.requestedBaseLots }));
      function observe() {
        const evidence = parseAccountEvidence({ ...identity, source: 'fixture', protocol: accountProtocol, trader: '1'.repeat(32),
          initialPositionBaseLots: '0', events }, identity);
        return reconcileMakerOrders(lifecycle, evidence).orders;
      }
      recordPilotObservation(pilot, observe(), at);
      const buy = intents.findIndex(order => order.side === 'buy');
      if (legacy) recordPilotCancelRequest(pilot, { submittedAt: at + 1, orderSequenceNumbers: ['1', '2'] });
      events.push({ ...venueOrder(buy), kind: 'fill', receivedAt: at + 2, eventIndex: 2, filledBaseLots: String(fillLots), remainingBaseLots: legacy ? '3' : '0' });
      recordPilotObservation(pilot, observe(), at + 2);
      assert.equal(pilot.order(bid.clientOrderId)?.status, legacy ? 'cancel-pending' : 'filled');
      assert.equal(pilot.position, fillLots);
      const ask = intents.findIndex(order => order.side === 'sell');
      recordPilotCancelRequest(pilot, { submittedAt: at + 2, orderSequenceNumbers: [String(ask + 1)] });
      pilot.close();
      pilot = openOrderJournal(path, 'offline-routing');
      assert.equal(recordPilotObservation(pilot, observe(), at + 2), 0);
      events.push({ ...venueOrder(ask), kind: 'cancelled', receivedAt: at + 3, eventIndex: 3, releasedBaseLots: intents[ask].requestedBaseLots });
      if (legacy) events.push({ ...venueOrder(buy), kind: 'cancelled', receivedAt: at + 3, eventIndex: 4, releasedBaseLots: '3' });
      recordPilotObservation(pilot, observe(), at + 3);
      assert.deepEqual(pilot.snapshot(), paper.orderState());
      assert.equal(recordPilotObservation(pilot, observe(), at + 3), 0);
      if (legacy) return { mode: 'legacy-paper-cancel-race', positionBaseLots: String(pilot.position), verifiedAfterRestart: true };
      const close = pilotClosePacket(pilot.position, lock.rules, event.book.bids[0][0], event.book.asks[0][0], expiry, 123n);
      assert.equal(close.orderFlags, OrderFlags.ReduceOnly);
      assert.equal(close.side, Side.Ask);
      assert.equal(close.minBaseLotsToFill, 1n);
      assert.equal(close.numBaseLots, 1n);
      assert.equal(pilotClosePacket(-1n, lock.rules, event.book.bids[0][0], event.book.asks[0][0], expiry, 124n).side, Side.Bid);
      assert.throws(() => pilotClosePacket(0n, lock.rules, 57, 58, expiry, 125n));
      const terms = { side: 'sell' as const, clientOrderId: '123', position: '1', lastValidSlot: String(expiry),
        price: String(close.priceInTicks * tick), estimatedFeeUsd: 0.01 * event.book.bids[0][0] * 0.00035 };
      recordCloseIntent(pilot, terms, at + 4);
      assert.throws(() => recordFinalClose(pilot, '123', 'fixture-close', '1', at + 5));
      recordFinalClose(pilot, '123', 'fixture-close', '0', at + 5);
      pilot.close();
      pilot = openOrderJournal(path, 'offline-routing');
      recordFinalClose(pilot, '123', 'fixture-close', '0', at + 5);
      assert.equal(pilot.position, 0n);
      return { mode: 'offline-fixture', market: 'SOL-PERP', bookSlot: event.book.slot, intentSha256: sha256(document(intents)),
        orders: pilot.snapshot().orders, positionBaseLots: String(pilot.position), verifiedAfterRestart: true };
    }
    throw new Error('No recorded pilot quote pair was found.');
  } finally { pilot.close(); }
}

const source = process.argv[2];
if (!source) throw new Error('Supply a recorded SOL maker paper pilot directory.');
const temporary = await mkdtemp(join(tmpdir(), 'v0cap-routing-'));
try { console.log(document({ oneLot: await verify(source, temporary), partialFill: await verify(source, temporary, true) })); }
finally { await rm(temporary, { recursive: true, force: true }); }
