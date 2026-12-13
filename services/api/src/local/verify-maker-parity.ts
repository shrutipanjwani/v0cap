import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createMarketConfigBuilder, getCancelAllDecoder, getPlacePostOnlyOrderDecoder, OrderFlags, Side, usdToQuoteLots } from '@ellipsis-labs/rise';
import { resolveSdkLocalnetProgramPaths, SdkLocalnetContext } from '@ellipsis-labs/rise/litesvm';
import { FailedTransactionMetadata } from 'litesvm';
import { address, getBase64EncodedWireTransaction, getCompiledTransactionMessageDecoder } from '@solana/kit';
import { createOrderedLoop, document, ndjson, sha256 } from '@market-reps/execution';
import { readVerifiedPaperRound, recordPaperOrderEvent, startPaperStream,
  type MakerDecision, type PaperPacket, type PaperStreamLock } from '@market-reps/execution/phoenix';
import { capturePhoenixPaperRound } from '@market-reps/execution/phoenix/paper-capture';
import { freezeMaker, loadMaker } from '../maker-artifact.ts';
import { openUnsignedMaker } from '../unsigned-maker.ts';

const [source, target, approvedDigest, captureSeconds] = process.argv.slice(2);
if (!source || !target) throw new Error('Supply a BTC archive, evidence directory, optional maker digest and optional forward capture seconds.');
const directory = resolve(target);
await mkdir(directory, { recursive: true, mode: 0o700 });
let round = source;
let forwardTrace: MakerDecision[] | undefined;
if (captureSeconds !== undefined) {
  const duration = Number(captureSeconds);
  if (!approvedDigest || !Number.isSafeInteger(duration) || duration < 15 || duration > 900)
    throw new Error('Forward capture requires a frozen digest and a duration between 15 and 900 seconds.');
  round = join(await mkdtemp(join(directory, 'forward-')), 'paper');
  forwardTrace = [];
  await capturePhoenixPaperRound('BTC', duration, round, undefined, async lock => {
    const { decide } = await loadMaker(directory, approvedDigest, lock);
    return startPaperStream(lock, (event, position) => {
      const decision = decide(event, position);
      forwardTrace!.push(decision);
      return decision;
    });
  });
}
const { raw, input, result: archive } = await readVerifiedPaperRound(round, approvedDigest ?
  async lock => startPaperStream(lock, (await loadMaker(directory, approvedDigest, lock)).decide) : startPaperStream);
const lock: PaperStreamLock = JSON.parse(raw);
assert.equal(lock.rules.symbol, 'BTC');
const digest = approvedDigest ?? await freezeMaker(directory, lock);
const open = () => loadMaker(directory, digest, lock);
await assert.rejects(loadMaker(directory, digest, { ...lock, budget: { ...lock.budget, quoteUsd: lock.budget.quoteUsd + 1 } }),
  /risk limits differ/);
const scratch = await mkdtemp(join(tmpdir(), 'maker-integrity-'));
try {
  const filename = digest + '.json';
  const changed = JSON.parse(await readFile(join(directory, filename), 'utf8'));
  changed.executable += '\n';
  await writeFile(join(scratch, filename), document(changed));
  await assert.rejects(loadMaker(scratch, digest, lock), /digest mismatch/);
} finally { await rm(scratch, { recursive: true, force: true }); }
const packets: PaperPacket[] = input.trimEnd().split('\n').map(line => JSON.parse(line));
const traces: Record<'paper' | 'replay' | 'unsigned', MakerDecision[]> = { paper: [], replay: [], unsigned: [] };

for (const mode of ['paper', 'replay'] as const) {
  const { decide } = await open();
  const run = startPaperStream(lock, (event, position) => {
    const decision = decide(event, position);
    traces[mode].push(decision);
    return decision;
  });
  const captured: PaperPacket[] = [];
  for (const packet of packets) {
    if (mode === 'replay') { run.ingest(packet); continue; }
    if (packet.event.kind === 'account' && packet.event.source === 'paper') continue;
    const next = run.next(packet.event, packet.receivedAt);
    captured.push(next);
    for (const update of run.ingest(next)) {
      const account = run.next({ kind: 'account', source: 'paper', update }, packet.receivedAt);
      run.ingest(account);
      captured.push(account);
    }
  }
  if (mode === 'paper') assert.equal(sha256(ndjson(captured)), sha256(input), 'Paper must regenerate every recorded account event.');
  assert.deepEqual(run.finish(sha256(input)), archive, mode + ' differs from the original forward paper evidence');
}

const { manifest } = await open();
const terms = manifest.terms;
const book = packets.flatMap(({ event }) => event.kind === 'market' && event.update.kind === 'book' ? [event.update.book] : [])
  .find(book => book.bids.length && book.asks.length)!;
const fixture = await SdkLocalnetContext.builder(resolveSdkLocalnetProgramPaths()).marketWithPrice(
  createMarketConfigBuilder().symbol(terms.symbol).baseLotDecimals(terms.baseLotsDecimals)
    .tickSizeInQuoteLotsPerBaseLot(BigInt(terms.tickSize)).build(), { value: BigInt(Math.round(book.bids[0][0] * 1000)), expo: 3 }).build();
await fixture.removeSplineLiquidity(terms.symbol);
const metadata = await fixture.metadata(), market = metadata.getMarket(terms.symbol)!;
const trader = fixture.getActor('orderbookTrader');
const venue = { symbol: market.symbol, tickSize: Number(market.tickSize), baseLotsDecimals: market.baseLotDecimals,
  marketPubkey: market.marketPubkey, accounts: { trader: trader.pubkey, traderAccount: trader.traderAccount,
    perpAssetMap: metadata.keys.perpAssetMap, orderbook: market.marketPubkey, splineCollection: market.splinePubkey,
    globalTraderIndex: metadata.keys.globalTraderIndex, activeTraderBuffer: metadata.keys.activeTraderBuffer,
    programAddress: metadata.keys.programId, globalConfigurationAddress: metadata.keys.globalConfig,
    logAuthorityAddress: fixture.fixture.addresses.logAuthority } };
await assert.rejects(openUnsignedMaker(directory, digest, lock, venue), /market identity/);
await assert.rejects(openUnsignedMaker(directory, digest, lock, { ...venue, symbol: 'SOL' }, 'litesvm'), /market identity/);
const adapter = await openUnsignedMaker(directory, digest, lock, venue, 'litesvm');
const journal = adapter.journal;
const wires: { sequence: number; transaction: string }[] = [];
fixture.vm.withSigverify(false).withTransactionHistory(0n);
let orderCount = 0, cancellations = 0;
const consume = createOrderedLoop<PaperPacket['event'], void>(lock.lockedAt, ({ event, sequence }) => {
  if (event.kind === 'account' && event.source === 'paper') {
    recordPaperOrderEvent(journal, event.update, sequence);
    return;
  }
  if (event.kind !== 'market') return;
  const { decision, transaction: tx } = adapter.prepare(event.update, { blockhash: fixture.vm.latestBlockhash(), lastValidBlockHeight: 150n });
  traces.unsigned.push(decision);
  if (!tx) return;
  assert.deepEqual(Object.entries(tx.signatures), [[trader.pubkey, null]]);
  const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  assert.ok(message.version === 0);
  assert.equal(message.instructions.length, Number(!!decision.withdraw) + decision.intents.length);
  for (const [index, ix] of message.instructions.entries()) {
    assert.equal(message.staticAccounts[ix.programAddressIndex], metadata.keys.programId);
    const keys = ix.accountIndices?.map(i => message.staticAccounts[i]);
    assert.ok(keys?.includes(market.marketPubkey) && keys.includes(address(trader.traderAccount)));
    if (!index && decision.withdraw) { getCancelAllDecoder().decode(ix.data!); cancellations++; continue; }
    const expected = decision.intents[index - Number(!!decision.withdraw)];
    const actual = getPlacePostOnlyOrderDecoder().decode(ix.data!);
    assert.deepEqual([actual.side, String(actual.clientOrderId), String(actual.numBaseLots),
      String(actual.priceInTicks * BigInt(terms.tickSize) * 10n ** BigInt(terms.baseLotsDecimals)),
      actual.orderFlags, actual.slide, actual.cancelExisting, actual.lastValidSlot],
    [expected.side === 'buy' ? Side.Bid : Side.Ask, expected.clientOrderId, expected.requestedBaseLots,
      expected.limitPriceQuoteLotsPerSol, OrderFlags.None, false, false, null]);
    orderCount++;
  }
  const outcome = fixture.vm.sendTransaction(tx);
  assert.ok(!(outcome instanceof FailedTransactionMetadata), 'Local Phoenix rejected packet ' + sequence + ': ' + outcome.toString());
  wires.push({ sequence, transaction: getBase64EncodedWireTransaction(tx) });
});
for (const packet of packets) consume.ingest(packet);
if (forwardTrace) assert.deepEqual(forwardTrace, traces.paper);
assert.deepEqual(traces.unsigned, traces.paper);
assert.deepEqual(traces.replay, traces.paper);
assert.equal(ndjson(traces.unsigned.flatMap(decision => decision.intents)), archive.intents);
assert.equal(String(journal.position), archive.receipt.endingInventoryBaseLots);
assert.ok(orderCount > 0 && cancellations > 0);
const oneSided = traces.paper.filter(d => d.reason === 'quote' && d.intents.length === 1);
for (const decision of traces.unsigned) {
  const position = BigInt(decision.positionLots);
  for (const order of decision.intents) {
    const size = BigInt(order.requestedBaseLots), price = BigInt(order.limitPriceQuoteLotsPerSol);
    const inventoryAtLimit = order.side === 'buy' ? position + size : size - position;
    assert.ok(inventoryAtLimit * price <= usdToQuoteLots(terms.inventoryUsd) * 10n ** BigInt(terms.baseLotsDecimals));
  }
}
for (const { positionLots, intents } of oneSided) {
  assert.equal(intents[0].side, BigInt(positionLots) < 0n ? 'buy' : 'sell');
}
const receipt = { market: 'BTC-PERP', capture: forwardTrace ? 'fresh-forward' : 'archived-forward', paperArchive: resolve(round), digest, executableSha256: manifest.executableSha256, sourceMarket: terms.marketPubkey,
  fixtureMarket: market.marketPubkey, inputSha256: sha256(input), packets: packets.length, marketEvents: traces.paper.length,
  books: archive.receipt.bookUpdates, modeledFills: archive.receipt.modeledFills, finalPositionLots: String(journal.position),
  intentSha256: archive.receipt.intentSha256, accountSha256: archive.receipt.accountSha256,
  decisionHashes: Object.fromEntries(Object.entries(traces).map(([mode, rows]) => [mode, sha256(ndjson(rows))])),
  orders: orderCount, quoteBatches: traces.paper.filter(d => d.intents.length).length, inventoryLimitedBatches: oneSided.length,
  withdrawals: traces.paper.filter(d => d.withdraw && d.withdraw !== 'replace').map(d => ({ at: d.at, reason: d.withdraw })),
  cancelInstructions: cancellations, unsignedTransactionsAcceptedByLiteSVM: wires.length, signatures: 0, broadcasts: 0 };
const group = join(directory, digest + '-' + sha256(input));
await mkdir(group, { recursive: true });
const evidence = await mkdtemp(join(group, 'verification-'));
await writeFile(join(evidence, 'decisions.ndjson'), ndjson(traces.paper));
await writeFile(join(evidence, 'unsigned-local.ndjson'), ndjson(wires));
await writeFile(join(evidence, 'receipt.json'), document(receipt));
console.log(JSON.stringify({ ...receipt, evidence }, null, 2));
