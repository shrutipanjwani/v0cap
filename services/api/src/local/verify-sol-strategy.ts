import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildPlaceMarketOrderDelegatedIx, createMarketConfigBuilder, Side, OrderFlags, type Authority, type TraderAddress } from '@ellipsis-labs/rise';
import { decodeTradeSummaryEvent, LocalnetTransactionError, SdkLocalnetContext, resolveSdkLocalnetProgramPaths } from '@ellipsis-labs/rise/litesvm';
import { address, getBase58Decoder, getBase64EncodedWireTransaction, getTransactionSize } from '@solana/kit';
import { createHash } from 'node:crypto';
import { checkNewCanaryGrant, solCanaryApproval, solCanaryAuthority, solCanaryMarketAccounts, solCanaryOrder } from '../sol-canary.ts';
import { finalizedSolFill } from '../sol-settlement.ts';
import { document, sha256 } from '@market-reps/execution';
import type { SolInput, SolOrder } from '@market-reps/execution/phoenix/sol-program';
import { openSolSession, replaySolSession, type FrozenSol, type SolLedgerRow } from '../sol-session.ts';
import { solIocInstruction, solIocPacket } from '../sol-ioc.ts';
import { matchSolPaper } from '../sol-paper.ts';

export async function verifySolStrategy(artifact: FrozenSol, folder: string, paperRecording?: string, scopedElf?: string) {
  const { program } = artifact.manifest;
  const rows: SolLedgerRow[] = [];
  const source = paperRecording ? replaySolSession(paperRecording, artifact, row => rows.push(row)) : undefined;
  if (source && (source.venue !== 'phoenix-paper' || source.pending || source.positionBaseLots !== '0' ||
      source.orders.length !== 2)) throw new Error('Supply a completed forward SOL paper round trip.');
  const firstBook = rows.find(row => row.packet.event.kind === 'book')?.packet.event;
  const openingPrice = firstBook?.kind === 'book' ? firstBook.book.bids[0][0] : 100;
  const config = createMarketConfigBuilder().symbol('SOL').baseLotDecimals(program.baseLotsDecimals)
    .tickSizeInQuoteLotsPerBaseLot(BigInt(program.tickSize)).fees({ takerFeeMicro: 350, makerFeeMicro: 0 }).build();
  const context = await SdkLocalnetContext.builder(resolveSdkLocalnetProgramPaths()).marketWithPrice(config,
    { value: BigInt(Math.round(openingPrice * 1000)), expo: 3 }).build();
  context.vm.warpToSlot(1n);
  await context.removeSplineLiquidity('SOL');
  const maker = context.getActor('orderbookTrader');
  const taker = context.getActor('taker0');
  if (!source) await context.trySend([await context.limitOrder(maker, 'SOL', Side.Bid, 1, 99.99),
    await context.limitOrder(maker, 'SOL', Side.Ask, 1, 100.01)], maker);
  const metadata = await context.metadata();
  const market = metadata.getMarket('SOL')!;
  assert.equal(market.takerFee, program.takerFee);
  const accounts = {
      programAddress: metadata.keys.programId, logAuthorityAddress: context.fixture.addresses.logAuthority,
      globalConfigurationAddress: metadata.keys.globalConfig, trader: taker.pubkey, traderAccount: address(taker.traderAccount) as TraderAddress,
      perpAssetMap: metadata.keys.perpAssetMap, orderbook: market.marketPubkey, splineCollection: market.splinePubkey,
      globalTraderIndex: metadata.keys.globalTraderIndex, activeTraderBuffer: metadata.keys.activeTraderBuffer,
  };
  async function deniedByGuard(ix: Parameters<typeof context.trySendAs>[0][number]) {
    await assert.rejects(context.trySendAs([ix], 'scope-relay'), (e: unknown) => {
      if (!(e instanceof LocalnetTransactionError) || e.instructionIndex() !== 0 || !e.metadata) return false;
      const logs = e.metadata.meta().logs();
      return logs.some(log => log.startsWith('Program ' + ix.programAddress + ' failed:')) &&
        !logs.some(log => log.startsWith('Program ' + metadata.keys.programId + ' invoke'));
    });
  }
  const startedAt = source?.startedAt ?? 3_600_001;
  const guard = scopedElf ? await (async () => {
    const elf = await readFile(scopedElf);
    const state = await context.addSigner('scope-state', 0n);
    const relay = await context.addSigner('scope-relay', 50_000_000n);
    const programId = await context.addSigner('scope-local-program', 0n);
    context.vm.addProgram(programId, elf);
    return { relay, scope: await solCanaryAuthority(programId, state, address(taker.pubkey)),
      binarySha256: createHash('sha256').update(elf).digest('hex'), approvalBytes: 0,
      setupRentLamports: '', approvalFeeLamports: '', approvalSignature: '' };
  })() : undefined;
  const session = source?.session ?? 'sol-fixture';
  const livePath = join(folder, 'phoenix.sqlite');
  const paperPath = join(folder, 'paper.sqlite');
  const openLive = () => openSolSession(livePath, artifact, session, startedAt, 'phoenix-litesvm');
  const fixtureTime = context.vm.getClock().unixTimestamp;
  let live = openLive();
  const paper = openSolSession(paperPath, artifact, session, startedAt, 'paper');
  const fills: Awaited<ReturnType<typeof execute>>[] = [];
  function input(event: SolInput, at: number) {
    const order = live.record(event, at);
    assert.deepEqual(paper.record(event, at), order);
    return order;
  }
  function quote(at: number, bid: number, ask: number): Extract<SolInput, { kind: 'book' }> {
    return { kind: 'book', book: { bids: [[bid, 1]], asks: [[ask, 1]], slot: Number(metadata.slot),
      timestamp: at, slotIndex: 0 } };
  }
  async function execute(order: SolOrder, event: Extract<SolInput, {kind: 'book'}>,
    confirmationAt = order.decisionAt + 250) {
    if (source) {
      context.vm.warpToSlot(BigInt(order.slot));
      await context.setMarkPrice('SOL', (event.book.bids[0][0] + event.book.asks[0][0]) / 2);
      await context.trySend([await context.cancelAll(maker, 'SOL')], maker);
      const [bid, ask] = [event.book.bids[0], event.book.asks[0]];
      await context.trySend([await context.limitOrder(maker, 'SOL', Side.Bid, Math.min(1, bid[1]), bid[0]),
        await context.limitOrder(maker, 'SOL', Side.Ask, Math.min(1, ask[1]), ask[0])], maker);
    }
    const before = (await context.position(taker, 'SOL')).baseLots;
    const terms = { symbol: market.symbol, tickSize: Number(market.tickSize), baseLotsDecimals: market.baseLotDecimals,
      position: before, slot: context.vm.getClock().slot, now: order.decisionAt };
    assert.throws(() => solIocPacket(order, program, { ...terms, now: order.decisionAt + 1001 }));
    const packet = solIocPacket(order, program, terms);
    assert.equal(packet.orderFlags, before === 0n ? OrderFlags.None : OrderFlags.ReduceOnly);
    let ix = solIocInstruction(order, program, terms, accounts);
    if (guard) {
      const { scope, relay } = guard;
      const clock = context.vm.getClock();
      clock.unixTimestamp = fixtureTime + BigInt(Math.floor((order.decisionAt - startedAt) / 1000));
      context.vm.setClock(clock);
      const venue = buildPlaceMarketOrderDelegatedIx({ ...accounts, traderWallet: scope.authority as Authority,
        permissionAccount: scope.permission, orderPacket: packet } as unknown as Parameters<typeof buildPlaceMarketOrderDelegatedIx>[0]).accounts;
      assert.deepEqual(solCanaryMarketAccounts(scope, accounts), venue);
      const orderIx = (leg: 'entry' | 'exit', ticks: bigint) => solCanaryOrder(scope, relay, venue, leg, ticks,
        packet.lastValidSlot, packet.clientOrderId);
      if (order.leg === 'entry') {
        const size = BigInt(98 + venue.length * 32);
        const approval = solCanaryApproval(scope, venue, { owner: context.getSigner(taker.seed),
          state: context.getSigner('scope-state'), relay, digest: artifact.digest, maxEntryTicks: packet.priceInTicks,
          minExitTicks: packet.priceInTicks * 9900n / 10000n, entryDeadline: clock.unixTimestamp + 900n,
          rentLamports: context.vm.minimumBalanceForRentExemption(size) });
        guard.approvalBytes = getTransactionSize(await context.buildTransaction(approval, taker.seed));
        assert.ok(guard.approvalBytes <= 1232);
        const ownerBalance = context.vm.getBalance(address(taker.pubkey))!;
        const grant = await context.trySend(approval, taker);
        const rent = context.vm.getBalance(scope.state)! + context.vm.getBalance(scope.permission)!;
        const setupFee = ownerBalance - context.vm.getBalance(address(taker.pubkey))! - rent;
        assert.ok(setupFee > 0n && setupFee <= 10000n);
        guard.setupRentLamports = String(rent);
        guard.approvalFeeLamports = String(setupFee);
        guard.approvalSignature = getBase58Decoder().decode(grant.metadata.signature());
        checkNewCanaryGrant(scope, address(taker.pubkey), relay, artifact.digest, venue, context.accountData(scope.state), context.accountData(scope.permission));
        await deniedByGuard(orderIx('exit', packet.priceInTicks));
        await deniedByGuard(orderIx('entry', packet.priceInTicks + 1n));
        const wrongRelay = solCanaryOrder(scope, address(maker.pubkey), venue, 'entry', packet.priceInTicks,
          packet.lastValidSlot, packet.clientOrderId);
        await deniedByGuard(wrongRelay);
        await assert.rejects(context.trySendAs([orderIx('entry', 1n)], 'scope-relay'), (e: unknown) =>
          e instanceof LocalnetTransactionError &&
          Boolean(e.metadata?.meta().logs().some(log => log.startsWith('Program ' + metadata.keys.programId + ' failed:'))));
        checkNewCanaryGrant(scope, address(taker.pubkey), relay, artifact.digest, venue, context.accountData(scope.state), context.accountData(scope.permission));
      }
      ix = orderIx(order.leg, packet.priceInTicks);
    }
    const balance = guard ? context.vm.getBalance(guard.relay) : null;
    const sent = guard ? await context.trySendAs([ix], 'scope-relay') : await context.trySend([ix], taker);
    let guardedFill;
    let networkFeeLamports;
    if (guard) {
      const wire = await context.buildTransaction([ix], 'scope-relay');
      assert.deepEqual(Buffer.from(wire.signatures[guard.relay]!), Buffer.from(sent.metadata.signature()));
      const groups = sent.metadata.innerInstructions().map((group, index) => ({ index,
        instructions: group.map(inner => ({ programIdIndex: inner.instruction().programIdIndex(),
          data: getBase58Decoder().decode(inner.instruction().data()), stackHeight: inner.stackHeight() })) }));
      guardedFill = finalizedSolFill(order, getBase64EncodedWireTransaction(wire), metadata.keys.programId, groups, false, guard.scope);
      const fee = balance! - context.vm.getBalance(guard.relay)!;
      assert.ok(fee > 0n && fee <= 10_000n);
      networkFeeLamports = String(fee);
      assert.equal(context.accountData(guard.scope.state)[0], order.leg === 'entry' ? 2 : 3);
      await deniedByGuard(ix);
      const opposite = Buffer.from(ix.data);
      opposite[0] = order.leg === 'entry' ? 2 : 1;
      await deniedByGuard({ ...ix, data: opposite });
    }
    const signature = getBase58Decoder().decode(sent.metadata.signature());
    live.close();
    live = openLive();
    assert.equal(live.state().pending, order.clientOrderId);
    if (!source) assert.equal(input({ kind: 'timer' }, order.decisionAt + 100), undefined);
    const summaries = sent.events().instructions.flatMap(instruction => instruction.events.map(decodeTradeSummaryEvent))
      .filter(summary => summary !== null);
    assert.equal(summaries.length, 1);
    const [summary] = summaries;
    assert.equal(summary.side, packet.side);
    assert.equal(summary.baseLotsFilled, 1n);
    const after = (await context.position(taker, 'SOL')).baseLots;
    const settlement = { kind: 'settlement' as const, clientOrderId: order.clientOrderId, filledBaseLots: String(summary.baseLotsFilled),
      positionBaseLots: String(after), quoteLots: String(summary.quoteLotsFilled), feeQuoteLots: String(summary.feeInQuoteLots) };
    const at = confirmationAt;
    if (guardedFill) assert.deepEqual(guardedFill, { filledBaseLots: settlement.filledBaseLots,
      quoteLots: settlement.quoteLots, feeQuoteLots: settlement.feeQuoteLots });
    live.record(settlement, at, signature);
    paper.record(matchSolPaper(order, program, event.book, before), at, 'displayed-depth');
    assert.equal(live.state().positionBaseLots, paper.state().positionBaseLots);
    return { leg: order.leg, clientOrderId: order.clientOrderId, signature, instructionSha256: sha256(Buffer.from(ix.data).toString('hex')),
      filledBaseLots: settlement.filledBaseLots, quoteLots: settlement.quoteLots, feeQuoteLots: settlement.feeQuoteLots, positionBaseLots: String(after),
      ...(networkFeeLamports && { networkFeeLamports }) };
  }
  try {
    if (source) {
      let book: Extract<SolInput, { kind: 'book' }> | undefined;
      let pending: SolOrder | undefined;
      for (const row of rows) {
        const { event, receivedAt } = row.packet;
        if (event.kind === 'settlement') {
          assert.ok(book && pending && event.clientOrderId === pending.clientOrderId);
          const fill = await execute(pending, book, receivedAt);
          assert.deepEqual([fill.filledBaseLots, fill.quoteLots, fill.feeQuoteLots, fill.positionBaseLots],
            [event.filledBaseLots, event.quoteLots, event.feeQuoteLots, event.positionBaseLots]);
          fills.push(fill);
          pending = undefined;
          continue;
        }
        if (event.kind === 'book') book = event;
        if (event.kind === 'gap') book = undefined;
        const decision = input(event, receivedAt);
        assert.deepEqual(decision, row.order);
        if (decision) pending = decision;
      }
      const venueReplay = replaySolSession(livePath, artifact);
      assert.deepEqual(venueReplay.orders, source.orders);
      assert.equal(venueReplay.positionBaseLots, '0');
      assert.equal(venueReplay.cashQuoteLots, source.cashQuoteLots);
      const receipt = { artifactSha256: artifact.digest, executableSha256: artifact.manifest.executableSha256,
        source: source.venue, venue: venueReplay.venue, session, events: source.events, intentSha256: sha256(document(source.orders)),
        endingBaseLots: venueReplay.positionBaseLots, feeQuoteLots: venueReplay.feeQuoteLots, cashQuoteLots: venueReplay.cashQuoteLots, fills,
        ...(guard && { scopedAuthority: guard }) };
      await writeFile(join(folder, 'receipt.json'), document(receipt), { flag: 'wx', mode: 0o600 });
      return receipt;
    }
    const start = startedAt;
    assert.equal(input(quote(start, 99.93, 99.95), start), undefined);
    assert.equal(input(quote(start + 4000, 99.99, 100.01), start + 4000), undefined);
    assert.equal(input({ kind: 'funding', effectiveAt: 3_600_000, rateQuoteLotsPerBaseLot: '0' }, start + 4000), undefined);
    input({ kind: 'gap' }, start + 4001);
    assert.equal(input(quote(start + 4002, 99.99, 100.01), start + 4002), undefined);
    const baseline = start + 6000;
    input(quote(baseline, 99.93, 99.95), baseline);
    const entryAt = baseline + 4000;
    const current = quote(entryAt, 99.99, 100.01);
    const entry = input(current, entryAt);
    assert.equal(entry?.leg, 'entry');
    fills.push(await execute(entry!, current));
    const exitAt = entryAt + 250 + program.holdMs;
    assert.equal(input({ kind: 'timer' }, exitAt), undefined);
    const exitBook = quote(exitAt + 1, 99.99, 100.01);
    const exit = input(exitBook, exitAt + 1);
    assert.equal(exit?.leg, 'exit');
    fills.push(await execute(exit!, exitBook));
    const venueReplay = replaySolSession(livePath, artifact);
    const paperReplay = replaySolSession(paperPath, artifact);
    assert.equal(venueReplay.positionBaseLots, '0');
    assert.equal(venueReplay.pending, null);
    assert.deepEqual(venueReplay.orders, paperReplay.orders);
    assert.equal(venueReplay.cashQuoteLots, paperReplay.cashQuoteLots);
    assert.equal(venueReplay.feeQuoteLots, paperReplay.feeQuoteLots);
    const rejection = openSolSession(join(folder, 'rejected.sqlite'), artifact, 'withdrawn-liquidity', start, 'phoenix-litesvm');
    try {
      rejection.record({ kind: 'funding', effectiveAt: 3_600_000, rateQuoteLotsPerBaseLot: '0' }, start);
      rejection.record(quote(start, 99.93, 99.95), start);
      const order = rejection.record(current, start + 4000);
      assert.ok(order);
      await context.trySend([await context.cancelAll(maker, 'SOL')], maker);
      const ix = solIocInstruction(order, program, { symbol: market.symbol, tickSize: Number(market.tickSize),
        baseLotsDecimals: market.baseLotDecimals, position: 0n, slot: metadata.slot, now: order.decisionAt }, accounts);
      await assert.rejects(() => context.trySend([ix], taker), (error: unknown) =>
        error instanceof LocalnetTransactionError && error.errorName() === 'OrderIocMinimumNotMet');
      const after = (await context.position(taker, 'SOL')).baseLots;
      rejection.record({ kind: 'settlement', clientOrderId: order.clientOrderId, filledBaseLots: '0', positionBaseLots: String(after),
        quoteLots: '0', feeQuoteLots: '0' }, start + 4500, 'OrderIocMinimumNotMet');
      assert.equal(rejection.state().pending, null);
      assert.equal(rejection.state().positionBaseLots, '0');
    } finally { rejection.close(); }
    const receipt = { artifactSha256: artifact.digest, executableSha256: artifact.manifest.executableSha256,
      venue: venueReplay.venue, intentSha256: sha256(document(venueReplay.orders)), orders: venueReplay.orders.length,
      endingBaseLots: venueReplay.positionBaseLots, venueFeeQuoteLots: venueReplay.feeQuoteLots,
      paperFeeQuoteLots: paperReplay.feeQuoteLots, rejectedIoc: 'OrderIocMinimumNotMet', fills };
    await writeFile(join(folder, 'receipt.json'), document(receipt), { flag: 'wx', mode: 0o600 });
    return receipt;
  } finally { live.close(); paper.close(); }
}
