import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createMarketConfigBuilder, Side } from '@ellipsis-labs/rise';
import { SdkLocalnetContext, resolveSdkLocalnetProgramPaths } from '@ellipsis-labs/rise/litesvm';
import { address, createSolanaRpc, lamports, type Transaction } from '@solana/kit';
import { FailedTransactionMetadata } from 'litesvm';
import { readPublishedFunding } from '@market-reps/execution/phoenix';
import { fetchPhoenixMarketRules } from '@market-reps/execution/phoenix/tape';
import { loadSolStrategy } from '../sol-artifact.ts';
import { checkCanaryGrant, solCanaryApproval, solCanaryAuthority, solCanaryMarketAccounts } from '../sol-canary.ts';
import { getPilotBook, openPilotBookFeed } from '../phoenix-pilot-venue.ts';
import { createScopedRelay, scopedRelayRpc } from '../sol-relay.ts';
import { driveSolWorker } from '../sol-worker.ts';
import { openSolPromotion } from '../sol-promotion.ts';
import type { PromotionTerms } from '../sol-arena.ts';

const [folder, directory, digest, elf, mode, stagedReview] = process.argv.slice(2);
if (!elf || !['--live-book', '--live-rpc', '--fixture'].includes(mode))
  throw new Error('Supply a new proof directory, frozen artifact directory, digest, guard ELF and --live-book, --live-rpc or --fixture.');
const live = mode === '--live-book';
const network = mode !== '--fixture';
const artifact = await loadSolStrategy(directory, digest);
await mkdir(folder, { mode: 0o700 });
const initial = live ? await getPilotBook(45000) : undefined;
const price = initial?.book.bids[0][0] ?? 100;
const config = createMarketConfigBuilder().symbol('SOL').baseLotDecimals(2).tickSizeInQuoteLotsPerBaseLot(100n)
  .fees({ takerFeeMicro: 350, makerFeeMicro: 0 }).build();
const ctx = await SdkLocalnetContext.builder(resolveSdkLocalnetProgramPaths())
  .marketWithPrice(config, { value: BigInt(Math.round(price * 1000)), expo: 3 }).build();
await ctx.removeSplineLiquidity('SOL');
const trader = ctx.getActor('taker0');
const maker = ctx.getActor('orderbookTrader');
const owner = ctx.getSigner(trader.seed);
const staged = stagedReview ? JSON.parse(await readFile(stagedReview, 'utf8')) : undefined;
if (staged) assert.equal(staged.strategyDigest, digest);
const relay = staged ? address(staged.relay) : await ctx.addSigner('scope-relay', 50_000_000n);
if (staged) ctx.vm.airdrop(relay, lamports(50_000_000n));
const state = await ctx.addSigner('scope-state', 0n);
const program = staged ? address(staged.program) : await ctx.addSigner('scope-local-program', 0n);
ctx.vm.addProgram(program, await readFile(elf));
const scope = await solCanaryAuthority(program, state, owner.address);
const meta = await ctx.metadata();
const market = meta.getMarket('SOL')!;
const accounts = solCanaryMarketAccounts(scope, { logAuthorityAddress: ctx.fixture.addresses.logAuthority,
  globalConfigurationAddress: meta.keys.globalConfig, traderAccount: trader.traderAccount, perpAssetMap: meta.keys.perpAssetMap,
  globalTraderIndex: meta.keys.globalTraderIndex, activeTraderBuffer: meta.keys.activeTraderBuffer,
  orderbook: market.marketPubkey, splineCollection: market.splinePubkey });
await ctx.trySend(solCanaryApproval(scope, accounts, { owner, state: ctx.getSigner('scope-state'), relay, digest,
  maxEntryTicks: 50000n, minExitTicks: 1n, entryDeadline: ctx.vm.getClock().unixTimestamp + 850n,
  rentLamports: ctx.vm.minimumBalanceForRentExemption(BigInt(98 + 32 * accounts.length)) }), trader);
checkCanaryGrant(scope, owner.address, relay, digest, accounts, ctx.accountData(state), ctx.accountData(scope.permission));
if (!live) {
  ctx.vm.warpToSlot(1n);
  await ctx.trySend([await ctx.limitOrder(maker, 'SOL', Side.Bid, 1, 99.99),
    await ctx.limitOrder(maker, 'SOL', Side.Ask, 1, 100.01)], maker);
}
let lastFrame: Awaited<ReturnType<typeof getPilotBook>> | undefined;
const simulate = async (tx: Transaction) => {
  assert.deepEqual(Object.keys(tx.signatures), [relay]);
  assert.equal(tx.signatures[relay], null);
  assert.ok(lastFrame);
  const [bid, ask] = [lastFrame.book.bids[0], lastFrame.book.asks[0]];
  if (network) ctx.vm.warpToSlot(BigInt(lastFrame.book.slot));
  if (network) await ctx.setMarkPrice('SOL', (bid[0] + ask[0]) / 2);
  if (live) {
    await ctx.trySend([await ctx.limitOrder(maker, 'SOL', Side.Bid, Math.min(1, bid[1]), bid[0]),
      await ctx.limitOrder(maker, 'SOL', Side.Ask, Math.min(1, ask[1]), ask[0])], maker);
  }
  ctx.vm.withSigverify(false).withBlockhashCheck(!network);
  try {
    const result = ctx.vm.simulateTransaction(tx);
    assert.ok(!(result instanceof FailedTransactionMetadata), result.toString());
    assert.ok(result.meta().logs().some(line => line === 'Program ' + scope.program + ' success'));
    assert.ok(result.meta().logs().some(line => line === 'Program ' + meta.keys.programId + ' success'));
    return ctx.vm.getClock().slot;
  } finally { ctx.vm.withSigverify(true).withBlockhashCheck(true); }
};
const rpc = createSolanaRpc(process.env.MARKET_REPS_SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com');
const transport = network ? scopedRelayRpc(rpc, simulate) : {
  latest: async () => ({ blockhash: ctx.vm.latestBlockhash(), lastValidBlockHeight: 150n }),
  preflight: async (tx: Transaction) => ({ slot: await simulate(tx), fee: 5000n }),
};
const prepared = createScopedRelay(scope, relay, accounts, { symbol: market.symbol, tickSize: Number(market.tickSize),
  baseLotsDecimals: market.baseLotDecimals }, transport.latest, transport.preflight);
const issuedAt = Date.now();
const terms: PromotionTerms = { protocol: 'v0cap-sol-promotion-v1', cluster: 'phoenix-litesvm', id: 'scoped-unsigned',
  thesis: 'rehearsal', run: 'rehearsal', evidence: 'local-rehearsal', digest, wallet: owner.address, issuedAt,
  entryDeadline: issuedAt + 300000, market: 'SOL-PERP', maxBaseLots: '1', maxEntryQuoteLots: '5000000', capBps: 10,
  holdMs: 10000, maxTransactions: 2, maxNetworkFeeLamports: '10000', stop: 'one entry and reduce-only exit' };
const forbidden = async (): Promise<never> => { throw new Error('Unsigned worker attempted dispatch or reconciliation.'); };
let delayedReply = false;
const worker = openSolPromotion({ terms, artifact, folder: join(folder, 'runs', terms.id) }, {
  ...prepared, wallet: owner.address, cluster: terms.cluster, scopedRelay: { program, state, relay, strategyDigest: digest },
  async prepareDirectional(order, frozen) {
    const wire = await prepared.prepareDirectional(order, frozen);
    if (delayedReply) await delay(Math.max(0, order.decisionAt + 1001 - Date.now()));
    return wire;
  },
  slot: forbidden, blockHeight: forbidden, broadcast: forbidden, settled: forbidden, status: forbidden });
const feed = live ? openPilotBookFeed() : undefined;
try {
  let frames = 0;
  const result = await driveSolWorker(worker, {
    entryDeadline: terms.entryDeadline, warm: prepared.warm,
    funding: async now => live ? readPublishedFunding(await fetchPhoenixMarketRules('SOL'), now - 7200000, now,
      AbortSignal.timeout(20000)) : [{ at: issuedAt, fundingQuoteLotsPerBaseLot: 0n }],
    async book() {
      if (!live && frames) await delay(3755);
      const referenceSlot = !live && network ? Number(await rpc.getSlot({ commitment: 'processed' })
        .send({ abortSignal: AbortSignal.timeout(2000) })) : 1;
      const at = Date.now();
      const frame = feed ? await feed.next() : { receivedAt: at, book: {
        bids: [[frames ? 99.99 : 99.93, 1] as [number, number]], asks: [[frames ? 100.01 : 99.95, 1] as [number, number]],
        slot: referenceSlot, slotIndex: 0, timestamp: at } };
      if (frame) { frames++; lastFrame = frame; }
      return frame;
    },
  });
  assert.ok(result?.order, 'No qualifying strategy decision during the rehearsal window.');
  const { order } = result;
  assert.equal(result.state, 'unsigned');
  assert.ok(result.wire && result.decisionAgeMs !== undefined && result.decisionAgeMs >= 0 && result.decisionAgeMs < 1000);
  assert.ok(Buffer.from(result.wire.transaction, 'base64').subarray(1, 65).every(byte => byte === 0));
  assert.equal(ctx.accountData(state)[0], 1);
  const fresh = { source: live ? 'Phoenix live book and funding' : 'local two-sided market', venue: 'phoenix-litesvm',
    feeSource: network ? 'mainnet RPC' : 'local fixture', order, frames, digest, relay,
    preparedAt: result.preparedAt, decisionAgeMs: result.decisionAgeMs, simulationSlot: result.wire.simulationSlot,
    networkFeeLamports: result.wire.networkFeeLamports, orderSignatures: 0, broadcasts: 0 };
  if (!network) {
    delayedReply = true;
    assert.equal((await worker.advance(forbidden)).state, 'expired-during-preparation');
  }
  await delay(Math.max(0, order.decisionAt + 1001 - Date.now()));
  assert.equal((await worker.advance()).state, 'expired-before-signing');
  assert.equal((await ctx.position(trader, 'SOL')).baseLots, 0n);
  await writeFile(join(folder, 'receipt.json'), JSON.stringify({ ...fresh, guardProgram: program, guardState: state,
    unsignedTransaction: result.wire.transaction, staleRetry: 'expired-before-signing',
    ...(!network && { delayedPreflight: 'expired-during-preparation' }) }, null, 2), { flag: 'wx' });
  console.log(JSON.stringify(fresh));
} finally { worker.close(); await feed?.close(); }
