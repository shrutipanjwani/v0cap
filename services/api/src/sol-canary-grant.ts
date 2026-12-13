import { createNoopSigner, address, appendTransactionMessageInstructions, compileTransaction, createSolanaRpc,
  createTransactionMessage, generateKeyPairSigner, getBase64EncodedWireTransaction, getTransactionSize,
  partiallySignTransaction, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
  type TransactionMessageBytesBase64 } from '@solana/kit';
import { createPhoenixClient, PHOENIX_LOG_AUTHORITY_ADDRESS, symbol } from '@ellipsis-labs/rise';
import { createPilotVenue } from './phoenix-pilot-venue.ts';
import { checkNewCanaryGrant, solCanaryApproval, solCanaryAuthority, solCanaryMarketAccounts } from './sol-canary.ts';
import { reviewCanaryRelease } from './sol-canary-release.ts';

export async function prepareCanaryGrant(elf: string, receipt: string, programId: string, wallet: string, relayAddress: string) {
  const release = await reviewCanaryRelease(elf, receipt, programId);
  const owner = createNoopSigner(address(wallet));
  const relay = address(relayAddress);
  if (relay === owner.address) throw new Error('The canary needs a distinct relay signer.');
  const rpcUrl = process.env.MARKET_REPS_SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
  const rpc = createSolanaRpc(rpcUrl);
  const venue = await createPilotVenue(wallet);
  const client = createPhoenixClient({ apiUrl: 'https://perp-api.phoenix.trade', rpcUrl, ws: false, exchangeMetadata: { stream: false } });
  try {
    await Promise.all([venue.reviewAccount(0n), client.exchange.ready()]);
    const ctx = client.exchange.instructionContext(symbol('SOL'));
    if (!ctx || ctx.market.marketPubkey !== '71Si24E4uc3oCaPbPZTozC1ptSNNqygjjebxSmErSsC2' ||
        Number(ctx.market.tickSize) !== 100 || ctx.market.baseLotsDecimals !== 2) throw new Error('Phoenix SOL market changed.');
    const state = await generateKeyPairSigner();
    const scope = await solCanaryAuthority(address(programId), state.address, owner.address);
    const venueAccounts = solCanaryMarketAccounts(scope, {
      traderAccount: venue.trader,
      orderbook: ctx.market.marketPubkey, splineCollection: ctx.market.splinePubkey, perpAssetMap: ctx.exchange.perpAssetMap,
      globalConfigurationAddress: ctx.exchange.globalConfig, logAuthorityAddress: PHOENIX_LOG_AUTHORITY_ADDRESS,
      globalTraderIndex: ctx.exchange.globalTraderIndex, activeTraderBuffer: ctx.exchange.activeTraderBuffer,
    });
    const options = () => ({ abortSignal: AbortSignal.timeout(10_000) });
    const [rent, {value: lifetime}, relayBalance] = await Promise.all([
      rpc.getMinimumBalanceForRentExemption(BigInt(98 + 32 * venueAccounts.length)).send(options()),
      rpc.getLatestBlockhash({commitment:'confirmed'}).send(options()),
      rpc.getBalance(relay, {commitment:'confirmed'}).send(options()),
    ]);
    if (relayBalance.value < 20000n) throw new Error('The relay needs 20,000 lamports for its two order fees.');
    const entryDeadline = BigInt(Math.floor(Date.now() / 1000) + 850);
    const ixs = solCanaryApproval(scope, venueAccounts, { owner, state, relay, digest: release.strategyDigest,
      maxEntryTicks: 50000n, minExitTicks: 1n, entryDeadline, rentLamports: rent });
    const msg = appendTransactionMessageInstructions(ixs, setTransactionMessageLifetimeUsingBlockhash(lifetime,
      setTransactionMessageFeePayer(owner.address, createTransactionMessage({version:0}))));
    const tx = await partiallySignTransaction([state.keyPair], compileTransaction(msg));
    if (getTransactionSize(tx) > 1232 || Object.keys(tx.signatures).length !== 2 || !tx.signatures[state.address] ||
        tx.signatures[owner.address] !== null) throw new Error('Unexpected approval size or required signers.');
    const wire = getBase64EncodedWireTransaction(tx);
    const [fee, sim] = await Promise.all([
      rpc.getFeeForMessage(Buffer.from(tx.messageBytes).toString('base64') as TransactionMessageBytesBase64,
        {commitment:'confirmed'}).send(options()),
      rpc.simulateTransaction(wire, {encoding:'base64',commitment:'confirmed',sigVerify:false,
        accounts:{addresses:[scope.state,scope.permission],encoding:'base64'}}).send(options()),
    ]);
    if (fee.value === null || fee.value > 10000n || sim.value.err || !sim.value.accounts?.every(Boolean) ||
        sim.value.accounts?.length !== 2) throw new Error('Scoped approval failed simulation or exceeded its network fee cap.');
    const [policy, permission] = sim.value.accounts;
    if (policy!.owner !== programId || permission!.owner !== venueAccounts[0].address) throw new Error('Unexpected simulated grant account owner.');
    checkNewCanaryGrant(scope, owner.address, relay, release.strategyDigest, venueAccounts,
      Buffer.from(policy!.data[0], 'base64'), Buffer.from(permission!.data[0], 'base64'));
    return { cluster:'solana-mainnet', owner: wallet, relay, ...scope, strategyDigest: release.strategyDigest, binarySha256: release.binarySha256,
      expiresAt: Number(entryDeadline) * 1000, lastValidBlockHeight: String(lifetime.lastValidBlockHeight), networkFeeLamports: String(fee.value),
      setupRentLamports: String(policy!.lamports + permission!.lamports), market:'SOL-PERP', entryBaseLots: '1', reduceOnlyExitBaseLots:'1',
      maxEntryUsd: 5, capBps: 10, holdSeconds: 10, transaction: wire };
  } finally {
    client.dispose();
  }
}
