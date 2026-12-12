import {
  address, appendTransactionMessageInstructions, compileTransaction, createSolanaRpc, createTransactionMessage,
  getAddressEncoder, getBase58Decoder, getBase64EncodedWireTransaction, setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash, type Instruction, type Signature, type TransactionMessageBytesBase64,
} from '@solana/kit';
import { baseLots, createPhoenixClient, decodeTrader, deriveTraderAddresses, OrderFlags, PHOENIX_PROGRAM_ADDRESS,
  Side, symbol, ticks, usdToQuoteLots, type Authority } from '@ellipsis-labs/rise';
import { PHOENIX_BOOK_SNAPSHOT, parseBookSnapshot } from '@market-reps/execution/phoenix/tape';
import type { BookSnapshot } from '@market-reps/execution/phoenix/tape';
import type { QuoteLifecycleEvent } from '@market-reps/execution';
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
export type PilotIntent = Extract<QuoteLifecycleEvent, { kind: 'intent' }>;

export async function getPilotBook(): Promise<{ book: BookSnapshot; receivedAt: number }> {
  const requestedAt = Date.now();
  const response = await fetch(PHOENIX_BOOK_SNAPSHOT, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(1_000) });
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

export async function createPilotVenue(wallet: string) {
  const authority = address(wallet);
  const trader = await deriveTraderAddresses(authority as Authority, 0, 0, PHOENIX_PROGRAM_ADDRESS).traderAccount();
  const signerPublicKey = Buffer.from(getAddressEncoder().encode(authority)).toString('base64');
  const buildArgs = { authority: authority as Authority, symbol: marketSymbol, ...signerOptions };

  async function verifyNetwork() {
    if (await rpc.getGenesisHash().send(options()) !== mainnetGenesis) throw new Error('Pilot RPC must be Solana mainnet.');
  }

  async function reviewAccount() {
    await verifyNetwork();
    const [onchain, balance] = await Promise.all([
      rpc.getAccountInfo(trader, { encoding: 'base64', commitment: 'confirmed' }).send(options()),
      rpc.getBalance(authority, { commitment: 'confirmed' }).send(options()),
    ]);
    if (!onchain.value || onchain.value.owner !== PHOENIX_PROGRAM_ADDRESS || onchain.value.executable) {
      throw new Error('This wallet needs an existing Phoenix mainnet cross-margin account.');
    }
    const decoded = decodeTrader(Buffer.from(onchain.value.data[0], 'base64'));
    if (decoded.key !== trader || decoded.authority !== authority || decoded.positionAuthority !== authority ||
        decoded.traderPdaIndex !== 0 || decoded.traderSubaccountIndex !== 0) {
      throw new Error('The pilot needs the original wallet authority on its own Phoenix cross-margin account.');
    }
    if (decoded.positions.entries.some(({ value }) => value.baseLotPosition !== 0n) || decoded.numMarketsWithSplines !== 0 ||
        decoded.occupiedConditionalOrderIndices.length !== 0) throw new Error('Pilot account must start flat with no splines or conditional orders.');
    const snapshot = await phoenix.api.traders().getTraderStateSnapshot(authority, { traderPdaIndex: 0 });
    const cross = snapshot.snapshot.subaccounts.find(row => row.subaccountIndex === 0);
    if (!cross || snapshot.authority !== authority || snapshot.traderPdaIndex !== 0 ||
        BigInt(snapshot.slot) + 10n < onchain.context.slot) throw new Error('The Phoenix account snapshot is unavailable or stale.');
    if (cross.orders.some(row => row.orders.some(order => BigInt(order.sizeRemainingLots) > 0n)) ||
        cross.positions.some(row => BigInt(row.basePositionLots) !== 0n) || cross.triggers.length || cross.splines.length) {
      throw new Error('Pilot account must start flat with zero working orders or triggers.');
    }
    if (decoded.state.quoteLotCollateral <= 0n && !decoded.spotCollaterals.some(asset => asset.balance > 0n)) {
      throw new Error('Deposit collateral into this wallet’s Phoenix cross-margin account before preparing quotes.');
    }
    if (balance.value < BigInt(pilotLimits.maxNetworkFeeLamports) * 2n) throw new Error('Wallet needs SOL for placement and cancellation network fees.');
    return { trader, accountSlot: Number(onchain.context.slot), quoteCollateralLots: String(decoded.state.quoteLotCollateral) };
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

  async function place(intents: PilotIntent[], tick: bigint, lastValidSlot: bigint) {
    if (intents.length !== 2 || new Set(intents.map(order => order.side)).size !== 2 || new Set(intents.map(order => order.clientOrderId)).size !== 2) {
      throw new Error('Pilot requires exactly one bid and one ask with different quote IDs.');
    }
    return prepare(await Promise.all(intents.map(intent => {
      const quantity = BigInt(intent.requestedBaseLots);
      const price = BigInt(intent.limitPriceQuoteLotsPerSol);
      if (quantity <= 0n || quantity > BigInt(pilotLimits.quoteBaseLots) || quantity > BigInt(pilotLimits.maxInventoryBaseLots) ||
          price <= 0n || price % tick !== 0n || quantity * price > usdToQuoteLots(pilotLimits.maxQuoteNotionalUsdc) * 100n) {
        throw new Error('A Phoenix quote exceeds the approved size, price precision or notional cap.');
      }
      return phoenix.ixs.buildPlacePostOnlyOrder({ ...buildArgs, orderPacket: {
        side: intent.side === 'buy' ? Side.Bid : Side.Ask, priceInTicks: ticks(price / tick), numBaseLots: baseLots(quantity),
        clientOrderId: BigInt(intent.clientOrderId), slide: false, cancelExisting: false, lastValidSlot, orderFlags: OrderFlags.None,
      } });
    })));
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

  return { wallet, trader, readRules, reviewAccount, verifyNetwork, place, cancel, traderEvents,
    slot: () => rpc.getSlot({ commitment: 'confirmed' }).send(options()),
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
