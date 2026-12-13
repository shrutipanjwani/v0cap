import {
  appendTransactionMessageInstruction, compileTransaction, createTransactionMessage, getAddressEncoder,
  getBase64EncodedWireTransaction, getTransactionSize, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
  createSolanaRpc, type TransactionMessageBytesBase64, type AccountMeta, type Address, type BlockhashLifetimeConstraint, type Transaction,
} from '@solana/kit';
import { solCanaryOrder, type Scope } from './sol-canary.ts';
import { checkSolIocFreshness, solIocMarketPacket } from './sol-ioc.ts';
import type { PromotionVenue } from './sol-promotion.ts';

export function createScopedRelay(scope: Scope, relay: Address, accounts: readonly AccountMeta[],
  rules: { symbol: string; tickSize: number; baseLotsDecimals: number },
  latestBlockhash: () => Promise<BlockhashLifetimeConstraint>,
  preflight: (transaction: Transaction, minimumSlot: bigint) => Promise<{ slot: bigint; fee: bigint }>) {
  let cached: { lifetime: BlockhashLifetimeConstraint; requestedAt: number } | undefined;
  async function warm() {
    const now = Date.now();
    if (!cached || now - cached.requestedAt >= 5000) cached = { lifetime: await latestBlockhash(), requestedAt: now };
  }
  const prepareDirectional: PromotionVenue['prepareDirectional'] = async (order, program) => {
    const now = Date.now();
    if (!cached || now - cached.requestedAt >= 15000) throw new Error('Scoped relay needs a recent blockhash.');
    const { lifetime } = cached;
    const slot = BigInt(order.slot);
    const packet = solIocMarketPacket(order, program, { ...rules, slot, now });
    const ix = solCanaryOrder(scope, relay, accounts, order.leg, packet.priceInTicks, packet.lastValidSlot, packet.clientOrderId);
    const message = setTransactionMessageLifetimeUsingBlockhash(lifetime,
      setTransactionMessageFeePayer(relay, createTransactionMessage({ version: 0 })));
    const tx = compileTransaction(appendTransactionMessageInstruction(ix, message));
    if (getTransactionSize(tx) > 1232 || Object.keys(tx.signatures).length !== 1 || tx.signatures[relay] !== null)
      throw new Error('Unexpected scoped relay transaction size or signer.');
    const result = await preflight(tx, slot);
    checkSolIocFreshness(order, { slot: result.slot, now: Date.now() });
    return { transaction: getBase64EncodedWireTransaction(tx), signerPublicKey: Buffer.from(getAddressEncoder().encode(relay)).toString('base64'),
      lastValidBlockHeight: String(lifetime.lastValidBlockHeight), networkFeeLamports: String(result.fee), simulationSlot: String(result.slot) };
  };
  return { warm, prepareDirectional };
}

export function scopedRelayRpc(rpc: ReturnType<typeof createSolanaRpc>,
  simulate = async (tx: Transaction, minContextSlot: bigint) => {
    const { context, value } = await rpc.simulateTransaction(getBase64EncodedWireTransaction(tx),
      { commitment: 'processed', minContextSlot, encoding: 'base64', sigVerify: false }).send({ abortSignal: AbortSignal.timeout(1000) });
    if (value.err !== null) throw new Error('Scoped Phoenix IOC failed unsigned simulation.');
    return context.slot;
  }) {
  const latest = async () => (await rpc.getLatestBlockhash({ commitment: 'confirmed' })
    .send({ abortSignal: AbortSignal.timeout(5000) })).value;
  async function preflight(tx: Transaction, minContextSlot: bigint) {
    const [slot, fee] = await Promise.all([simulate(tx, minContextSlot),
      rpc.getFeeForMessage(Buffer.from(tx.messageBytes).toString('base64') as TransactionMessageBytesBase64,
        { commitment: 'processed', minContextSlot }).send({ abortSignal: AbortSignal.timeout(1000) })]);
    if (fee.value === null || fee.context.slot < minContextSlot || fee.context.slot > minContextSlot + 4n)
      throw new Error('Scoped Phoenix IOC fee quote unavailable or outside the slot window: ' + fee.context.slot + ' vs ' + minContextSlot);
    return { slot, fee: fee.value };
  }
  return { latest, preflight };
}
