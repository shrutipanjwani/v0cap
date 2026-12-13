import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { checkCanaryGrant, solCanaryAuthority, solCanaryMarketAccounts, type Scope } from './sol-canary.ts';
import { createScopedRelay, scopedRelayRpc } from './sol-relay.ts';
import { reviewCanaryRelease } from './sol-canary-release.ts';
import type { PromotionVenue } from './sol-promotion.ts';
import { solIocInstruction } from './sol-ioc.ts';
import type { SolOrder, SolProgram } from '@market-reps/execution/phoenix/sol-program';
import { PilotCheckFailed } from './pilot-dispatch.ts';
import {
  address, appendTransactionMessageInstructions, compileTransaction, createSolanaRpc, createTransactionMessage,
  getAddressEncoder, getBase58Decoder, getBase64EncodedWireTransaction, setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash, type Instruction, type Signature, type TransactionMessageBytesBase64,
} from '@solana/kit';
import { createPhoenixClient, decodeTrader, deriveTraderAddresses, PHOENIX_LOG_AUTHORITY_ADDRESS, PHOENIX_PROGRAM_ADDRESS,
  symbol, type Authority } from '@ellipsis-labs/rise';
import { PHOENIX_BOOK_SNAPSHOT, parseBookSnapshot, readPhoenixPublic, receiveBooks, cursorRegressed } from '@market-reps/execution/phoenix/tape';
import type { BookSnapshot } from '@market-reps/execution/phoenix/tape';
import { pilotClosePacket, pilotOrderPackets } from './phoenix-pilot-orders.ts';
import type { MakerOrderIntent } from '@market-reps/execution/phoenix';
import { pilotLimits } from '@market-reps/execution/phoenix';
export { pilotLimits };

const phoenixUrl = 'https://perp-api.phoenix.trade';
const rpcUrl = process.env.MARKET_REPS_SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
const rpc = createSolanaRpc(rpcUrl);
const phoenix = createPhoenixClient({ apiUrl: phoenixUrl, rpcUrl, ws: false, exchangeMetadata: { stream: false } });
const mainnetGenesis = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const marketAddress = '71Si24E4uc3oCaPbPZTozC1ptSNNqygjjebxSmErSsC2';
const marketSymbol = symbol('SOL');
const signerOptions = { traderPdaIndex: 0, traderSubaccountIndex: 0 };
const options = () => ({ abortSignal: AbortSignal.timeout(6_000) });
export type PilotIntent = MakerOrderIntent;

export async function getPilotBook(maxWaitMs = 0): Promise<{ book: BookSnapshot; receivedAt: number }> {
  const { response, requestedAt } = await readPhoenixPublic(PHOENIX_BOOK_SNAPSHOT, 1_000, maxWaitMs);
  if (!response.ok || Number(response.headers.get('age')) > 0) throw new Error('Fresh Phoenix SOL order book unavailable.');
  const row = await response.json();
  const receivedAt = Date.now();
  const book = row?.symbol === 'SOL' && row.bypassExecutionBand !== true ?
    parseBookSnapshot({ ...row, transport: 'http', requestedAt, slotIndex: null, timestamp: null }) : undefined;
  if (!book || receivedAt - requestedAt > 1_000 || !book.bids.length || !book.asks.length || book.bids[0][0] >= book.asks[0][0]) {
    throw new Error('Phoenix SOL order book is stale, locked, or incomplete.');
  }
  return { book, receivedAt };
}

export function openPilotBookFeed() {
  const stop = new AbortController();
  type Frame = Awaited<ReturnType<typeof getPilotBook>>;
  let deliver: ((frame?: Frame) => void) | undefined;
  let previous: BookSnapshot | undefined;
  let lastReceipt = 0;
  let gap = false;
  const connection = (async () => {
    while (!stop.signal.aborted) {
      await receiveBooks('SOL', stop.signal, (book, receivedAt) => {
        if (!book.bids.length || !book.asks.length || book.bids[0][0] >= book.asks[0][0]) return 'invalid-book';
        if (!cursorRegressed(book, previous)) deliver?.({ book, receivedAt });
      }).catch(() => 'socket-error');
      if (!stop.signal.aborted) {
        gap = true;
        deliver?.();
        await delay(1000, undefined, { signal: stop.signal }).catch(() => {});
      }
    }
  })();
  return {
    async next() {
      if (gap) { gap = false; return; }
      const socket = await new Promise<Frame | undefined>(resolve => {
        const timer = setTimeout(resolve, 350);
        deliver = frame => { clearTimeout(timer); resolve(frame); };
      });
      deliver = undefined;
      if (gap) { gap = false; return; }
      const frame = socket ?? await getPilotBook().catch(() => undefined);
      if (!frame || cursorRegressed(frame.book, previous)) return Date.now() - lastReceipt < 5000 ? null : undefined;
      lastReceipt = frame.receivedAt;
      previous = frame.book;
      return frame;
    },
    async close() { stop.abort(); await connection; },
  };
}

export async function createPilotVenue(wallet: string) {
  const authority = address(wallet);
  const trader = await deriveTraderAddresses(authority as Authority, 0, 0, PHOENIX_PROGRAM_ADDRESS).traderAccount();
  const signerPublicKey = Buffer.from(getAddressEncoder().encode(authority)).toString('base64');
  const buildArgs = { authority: authority as Authority, symbol: marketSymbol, ...signerOptions };

  async function verifyNetwork() {
    if (await rpc.getGenesisHash().send(options()) !== mainnetGenesis) throw new Error('Pilot RPC must be Solana mainnet.');
  }

  async function reviewAccount(expectedPosition = 0n, minimumSlot = 0n, requiredFees = 3n, feePayer = authority) {
    const [onchain, balance, snapshot] = await Promise.all([
      rpc.getAccountInfo(trader, { encoding: 'base64', commitment: 'confirmed', minContextSlot: minimumSlot }).send(options()),
      rpc.getBalance(feePayer, { commitment: 'confirmed' }).send(options()),
      phoenix.api.traders().getTraderStateSnapshot(authority, { traderPdaIndex: 0 }),
      verifyNetwork(),
    ]);
    if (!onchain.value || onchain.value.owner !== PHOENIX_PROGRAM_ADDRESS || onchain.value.executable) {
      throw new PilotCheckFailed('This wallet needs an existing Phoenix mainnet cross-margin account.');
    }
    const decoded = decodeTrader(Buffer.from(onchain.value.data[0], 'base64'));
    if (decoded.key !== trader || decoded.authority !== authority || decoded.positionAuthority !== authority ||
        decoded.traderPdaIndex !== 0 || decoded.traderSubaccountIndex !== 0) {
      throw new PilotCheckFailed('The pilot needs the original wallet authority on its own Phoenix cross-margin account.');
    }
    if (decoded.numMarketsWithSplines !== 0 ||
        decoded.occupiedConditionalOrderIndices.length !== 0) throw new PilotCheckFailed('Pilot account must start flat with no splines or conditional orders.');
    const cross = snapshot.snapshot.subaccounts.find(row => row.subaccountIndex === 0);
    if (!cross || snapshot.authority !== authority || snapshot.traderPdaIndex !== 0 ||
        BigInt(snapshot.slot) < minimumSlot || BigInt(snapshot.slot) + 10n < onchain.context.slot) throw new PilotCheckFailed('The Phoenix account snapshot is unavailable or stale.');
    const positions = cross.positions.filter(row => BigInt(row.basePositionLots) !== 0n);
    const actualPosition = positions.reduce((sum, row) => sum + BigInt(row.basePositionLots), 0n);
    if (positions.length > 1 || positions.some(row => row.symbol !== 'SOL' && row.symbol !== 'SOL-PERP') || actualPosition !== expectedPosition) {
      throw new PilotCheckFailed('The Phoenix account position disagrees with the pilot journal.');
    }
    if (snapshot.snapshot.capabilities.state === 'cold') {
      const inventory = decoded.positions.entries.filter(({ value }) => value.baseLotPosition !== 0n);
      if (expectedPosition === 0n ? inventory.length !== 0 : inventory.length !== 1 ||
          inventory[0].value.baseLotPosition !== expectedPosition || Number(inventory[0].key) !== (await readRules()).assetId) {
        throw new PilotCheckFailed('The onchain Phoenix inventory disagrees with the pilot journal.');
      }
    }
    if (cross.orders.some(row => row.orders.some(order => BigInt(order.sizeRemainingLots) > 0n)) ||
        cross.triggers.length || cross.splines.length) {
      throw new PilotCheckFailed('Pilot account must start flat with zero working orders or triggers.');
    }
    if (requiredFees >= 2n && decoded.state.quoteLotCollateral <= 0n && !decoded.spotCollaterals.some(asset => asset.balance > 0n)) {
      throw new PilotCheckFailed('Deposit collateral into this wallet’s Phoenix cross-margin account before preparing quotes.');
    }
    if (balance.value < BigInt(pilotLimits.maxNetworkFeeLamports) * requiredFees) throw new PilotCheckFailed('Wallet needs sufficient SOL for the remaining pilot network fees.');
    return { trader, accountSlot: Number(snapshot.slot), positionBaseLots: String(actualPosition), makerMultiplier: snapshot.snapshot.makerFeeOverrideMultiplier,
      takerMultiplier: snapshot.snapshot.takerFeeOverrideMultiplier, quoteCollateralLots: String(decoded.state.quoteLotCollateral) };
  }

  async function readRules() {
    const market = await phoenix.api.exchange().getMarket('SOL');
    if (market.symbol !== 'SOL' || market.marketPubkey !== marketAddress || market.isolatedOnly || market.marketStatus !== 'active' ||
        market.baseLotsDecimals !== 2 || !Number.isSafeInteger(market.tickSize) || market.tickSize <= 0) {
      throw new Error('Phoenix SOL market differs from the pilot’s supported market and lot size.');
    }
    return { ...market, source: phoenixUrl + '/v1/view/exchange/market/SOL', capturedAt: Date.now() };
  }

  async function prepare(instructions: Instruction[]) {
    if (!instructions.length || instructions.length > 2 || instructions.some(ix => ix.programAddress !== PHOENIX_PROGRAM_ADDRESS ||
        !ix.accounts?.some(account => account.address === trader) || !ix.accounts.some(account => account.address === marketAddress))) {
      throw new Error('Pilot transaction contains an unexpected program or account.');
    }
    const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send(options());
    const message = appendTransactionMessageInstructions(instructions, setTransactionMessageLifetimeUsingBlockhash(lifetime,
      setTransactionMessageFeePayer(authority, createTransactionMessage({ version: 0 }))));
    const compiled = compileTransaction(message);
    if (Object.keys(compiled.signatures).length !== 1 || !(authority in compiled.signatures)) {
      throw new Error('Pilot transaction requires an unexpected signer.');
    }
    const transaction = getBase64EncodedWireTransaction(compiled);
    const [{ value: simulation }, { value: fee }] = await Promise.all([
      rpc.simulateTransaction(transaction, { commitment: 'confirmed', encoding: 'base64', sigVerify: false }).send(options()),
      rpc.getFeeForMessage(Buffer.from(compiled.messageBytes).toString('base64') as TransactionMessageBytesBase64,
        { commitment: 'confirmed' }).send(options()),
    ]);
    if (simulation.err !== null) throw new Error('Phoenix rejected transaction simulation. Check the account, margin and price, then prepare again.');
    if (fee === null || fee > BigInt(pilotLimits.maxNetworkFeeLamports)) throw new Error('Pilot network fee is unavailable or over the fee cap.');
    return { transaction, signerPublicKey, networkFeeLamports: String(fee), lastValidBlockHeight: String(lifetime.lastValidBlockHeight) };
  }

  async function place(intents: PilotIntent[], rules: Awaited<ReturnType<typeof readRules>>, lastValidSlot: bigint) {
    const packets = pilotOrderPackets(intents, rules, lastValidSlot);
    return prepare(await Promise.all(packets.map(orderPacket => phoenix.ixs.buildPlacePostOnlyOrder({ ...buildArgs, orderPacket }))));
  }

  async function prepareDirectional(order: SolOrder, program: SolProgram) {
    const [market, account, slot] = await Promise.all([readRules(),
      reviewAccount(order.leg === 'entry' ? 0n : 1n, BigInt(order.slot)),
      rpc.getSlot({ commitment: 'confirmed', minContextSlot: BigInt(order.slot) }).send(options()),
      phoenix.exchange.ready()]);
    const context = phoenix.exchange.instructionContext(marketSymbol);
    if (!context || context.market.marketPubkey !== marketAddress || context.market.tickSize !== market.tickSize ||
        context.market.baseLotsDecimals !== market.baseLotsDecimals) throw new Error('Phoenix SOL market metadata changed.');
    const ix = solIocInstruction(order, program, { ...market, position: BigInt(account.positionBaseLots), slot, now: Date.now() }, {
      programAddress: PHOENIX_PROGRAM_ADDRESS, globalConfigurationAddress: context.exchange.globalConfig,
      logAuthorityAddress: PHOENIX_LOG_AUTHORITY_ADDRESS, trader: authority, traderAccount: trader,
      orderbook: context.market.marketPubkey, splineCollection: context.market.splinePubkey, perpAssetMap: context.exchange.perpAssetMap,
      globalTraderIndex: context.exchange.globalTraderIndex, activeTraderBuffer: context.exchange.activeTraderBuffer,
    });
    const wire = await prepare([ix]);
    const elapsed = Date.now() - order.decisionAt;
    if (elapsed >= 1000) throw new Error(`Unsigned Phoenix IOC expired during preparation (${elapsed} ms).`);
    return wire;
  }

  function close(packet: ReturnType<typeof pilotClosePacket>) {
    return phoenix.ixs.buildPlaceMarketOrder({ ...buildArgs, orderPacket: packet }).then(ix => prepare([ix]));
  }

  function cancel(orders: { priceInTicks: string; orderSequenceNumber: string }[]) {
    if (!orders.length || orders.length > 2) throw new Error('Select only the pilot quotes for cancellation.');
    return phoenix.ixs.buildCancelOrdersById({ ...buildArgs, orders }).then(ix => prepare([ix]));
  }

  async function* traderEvents(signal: AbortSignal) {
    const client = createPhoenixClient({ apiUrl: phoenixUrl, rpcUrl, ws: { connectMode: 'lazy' }, exchangeMetadata: { stream: false } });
    try {
      if (!client.streams?.traderState) throw new Error('Phoenix account WebSocket is unavailable.');
      for await (const frame of client.streams.traderState(authority, 0, signal)) {
        if (frame.authority !== authority || frame.traderPdaIndex !== 0) throw new Error('Unexpected Phoenix account WebSocket identity.');
        const cross = frame.subaccounts.find(row => row.subaccountIndex === 0);
        const delta = frame.deltas.find(row => row.subaccountIndex === 0);
        if (!cross && !delta) continue;
        yield { receivedAt: Date.now(), slot: String(frame.slot), messageType: frame.messageType,
          orders: (cross?.orders ?? delta?.orders ?? []).filter(row => row.symbol === 'SOL' || row.symbol === 'SOL-PERP').flatMap(row => row.orders),
          fills: (delta?.tradeHistory ?? []).filter(row => (row.market === 'SOL' || row.market === 'SOL-PERP') && row.liquidity === 'maker'),
          sequence: cross?.sequence ?? delta?.sequence };
      }
    } finally { client.dispose(); }
  }

  const settlement = (scope?: Scope): PromotionVenue['settled'] => async (order, dispatch) => {
    const tx = await rpc.getTransaction(dispatch.signature,{encoding:'base64',commitment:'finalized',maxSupportedTransactionVersion:0}).send(options());
    if (!tx?.meta) return;
    if (tx.transaction[0] !== dispatch.signed) throw new Error('Finalized wire differs from the approved transaction.');
    const {finalizedSolFill} = await import('./sol-settlement.ts');
    const fill = finalizedSolFill(order,dispatch.signed,PHOENIX_PROGRAM_ADDRESS,tx.meta.innerInstructions ?? [],tx.meta.err !== null,scope);
    const position = order.leg === 'entry' ? BigInt(fill.filledBaseLots) : 1n - BigInt(fill.filledBaseLots);
    const account = await reviewAccount(position,tx.slot,0n);
    return {...fill,positionBaseLots:account.positionBaseLots,slot:String(tx.slot),networkFeeLamports:String(tx.meta.fee)};
  };

  async function prepareDirectionalMetadata() {
    await phoenix.exchange.ready();
  }

  async function scopedRelay(grantPath: string, digest: string, forSigning: boolean, staged?: { program: string; relay: string }) {
    const grant = JSON.parse(await readFile(grantPath, 'utf8'));
    const elf = process.env.V0CAP_CANARY_ELF;
    const receipt = process.env.V0CAP_CANARY_RECEIPT;
    if (!elf || !receipt) throw new Error('Set V0CAP_CANARY_ELF and V0CAP_CANARY_RECEIPT to the reviewed local release.');
    const relay = address(grant.relay);
    if (staged && (grant.program !== staged.program || relay !== staged.relay)) throw new Error('Grant differs from the staged program or relay.');
    if (grant.cluster !== 'solana-mainnet' || grant.owner !== wallet || relay === authority ||
        grant.strategyDigest !== digest) throw new Error('Scoped grant differs from the promotion.');
    const scope = await solCanaryAuthority(address(grant.program), address(grant.state), authority);
    if (scope.authority !== grant.authority || scope.permission !== grant.permission) throw new Error('Invalid grant addresses.');
    const [release, rules, grantAccounts] = await Promise.all([
      reviewCanaryRelease(elf, receipt, scope.program), readRules(),
      rpc.getMultipleAccounts([scope.state, scope.permission], { encoding: 'base64', commitment: 'finalized' }).send(options()),
      phoenix.exchange.ready(),
    ]);
    if (release.binarySha256 !== grant.binarySha256 || release.strategyDigest !== digest)
      throw new Error('Relay release differs from the rehearsed guard or strategy.');
    const ctx = phoenix.exchange.instructionContext(marketSymbol);
    if (!ctx || ctx.market.marketPubkey !== marketAddress || ctx.market.tickSize !== 100 || rules.tickSize !== 100 ||
        ctx.market.baseLotsDecimals !== 2) throw new Error('Scoped SOL market metadata changed.');
    const accounts = solCanaryMarketAccounts(scope, { traderAccount: trader, orderbook: marketAddress,
      splineCollection: ctx.market.splinePubkey, perpAssetMap: ctx.exchange.perpAssetMap,
      globalConfigurationAddress: ctx.exchange.globalConfig, logAuthorityAddress: PHOENIX_LOG_AUTHORITY_ADDRESS,
      globalTraderIndex: ctx.exchange.globalTraderIndex, activeTraderBuffer: ctx.exchange.activeTraderBuffer });
    const [policy, permission] = grantAccounts.value;
    if (policy?.owner !== scope.program || permission?.owner !== PHOENIX_PROGRAM_ADDRESS || policy.executable || permission.executable)
      throw new Error('Missing finalized scoped grant or Phoenix permission.');
    const data = Buffer.from(policy.data[0], 'base64');
    checkCanaryGrant(scope, authority, relay, digest, accounts, data, Buffer.from(permission.data[0], 'base64'), [1, 2, 3]);
    await reviewAccount(data[0] === 2 ? 1n : 0n, grantAccounts.context.slot, data[0] === 1 ? 2n : 0n, relay);
    const { latest, preflight } = scopedRelayRpc(rpc);
    const prepared = createScopedRelay(scope, relay, accounts, rules, latest, preflight);
    return { ...prepared, scopedRelay: { program: scope.program, state: scope.state, relay, strategyDigest: digest },
      async prepareDirectional(order: SolOrder, program: SolProgram) {
        const [wire] = await Promise.all([prepared.prepareDirectional(order, program),
          forSigning ? reviewAccount(order.leg === 'entry' ? 0n : 1n, BigInt(order.slot), order.leg === 'entry' ? 2n : 1n, relay) : undefined]);
        return wire;
      },
      settled: settlement(scope) };
  }
  return { cluster:'solana-mainnet' as const, scopedRelayVenue: scopedRelay, settled: settlement(), wallet, trader, readRules, reviewAccount, verifyNetwork, place, cancel, close, prepareDirectionalMetadata, prepareDirectional, traderEvents,
    slot: () => rpc.getSlot({ commitment: 'confirmed' }).send(options()),
    finalBlockHeight: () => rpc.getBlockHeight({ commitment: 'finalized' }).send(options()),
    blockHeight: () => rpc.getBlockHeight({ commitment: 'confirmed' }).send(options()),
    status: (signature: Signature) => rpc.getSignatureStatuses([signature], { searchTransactionHistory: true }).send(options()).then(row => row.value[0]),
    broadcast: (signed: string) => rpc.sendTransaction(signed as ReturnType<typeof getBase64EncodedWireTransaction>,
      { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 0n }).send(options()),
  };
}

export async function verifyPilotApproval(approved: { transaction: string; signerPublicKey: string }, signed: string) {
  const reviewed = Buffer.from(approved.transaction, 'base64');
  const bytes = Buffer.from(signed, 'base64');
  if (reviewed[0] !== 1 || bytes[0] !== 1 || bytes.length !== reviewed.length ||
      reviewed.length <= 65 || !bytes.subarray(65).equals(reviewed.subarray(65))) {
    throw new Error('The signed bytes differ from the reviewed pilot transaction.');
  }
  const key = await crypto.subtle.importKey('raw', Buffer.from(approved.signerPublicKey, 'base64'), 'Ed25519', false, ['verify']);
  if (!await crypto.subtle.verify('Ed25519', key, bytes.subarray(1, 65), bytes.subarray(65))) {
    throw new Error('The pilot wallet signature is invalid.');
  }
  return getBase58Decoder().decode(bytes.subarray(1, 65)) as Signature;
}
