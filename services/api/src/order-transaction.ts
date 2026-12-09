import {
  address, appendTransactionMessageInstruction, compileTransaction, createSolanaRpc, createTransactionMessage,
  getAddressEncoder, getBase64EncodedWireTransaction, isAddress, setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash, type TransactionMessageBytesBase64,
} from '@solana/kit';
import { PHOENIX_PROGRAM_ADDRESS, symbol, type Authority } from '@ellipsis-labs/rise';
import type { Observation, OrderSimulation, OrderSimulationRequest } from '@market-reps/arena-contract';
import { OrderReviewError, phoenix, reviewOrder } from './order-review.ts';

const rpc = createSolanaRpc(process.env.MARKET_REPS_SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com');
const traderSubaccountIndex = 0;

export async function simulateOrder(observation: Observation, input: OrderSimulationRequest): Promise<OrderSimulation> {
  if (!isAddress(input.authority)) throw new OrderReviewError('Connect a valid Solana wallet.', 400);
  const authority = address(input.authority);
  const { review, packet, market } = await reviewOrder(observation, input, false);
  if (review.id !== input.reviewId) throw new OrderReviewError('Phoenix market terms changed. Reopen the order review.');
  const remaining = (review.expiresAt ?? 0) - Date.now();
  if (remaining <= 0) throw new OrderReviewError('This review expired. Load a new live snapshot.');

  const rpcOptions = { abortSignal: AbortSignal.timeout(Math.min(8_000, remaining)) };
  const [instruction, { value: blockhash }] = await Promise.all([
    phoenix.ixs.placeMarketOrder({ authority: authority as Authority, symbol: symbol('SOL'), orderPacket: packet, traderPdaIndex: 0, traderSubaccountIndex }),
    rpc.getLatestBlockhash({ commitment: 'confirmed', minContextSlot: BigInt(review.bookSlot) }).send(rpcOptions),
  ]);
  if (instruction.programAddress !== PHOENIX_PROGRAM_ADDRESS || !instruction.accounts.some(account => account.address === market)) {
    throw new OrderReviewError('The transaction accounts differ from the reviewed Phoenix market.', 503);
  }

  const message = appendTransactionMessageInstruction(instruction, setTransactionMessageLifetimeUsingBlockhash(
    blockhash, setTransactionMessageFeePayer(authority, createTransactionMessage({ version: 0 })),
  ));
  const compiled = compileTransaction(message);
  if (Object.keys(compiled.signatures).length !== 1 || !(authority in compiled.signatures)) {
    throw new OrderReviewError('The transaction requires an unexpected signer.', 503);
  }
  const transaction = getBase64EncodedWireTransaction(compiled);
  const [simulation, fee] = await Promise.all([
    rpc.simulateTransaction(transaction, { commitment: 'confirmed', encoding: 'base64', sigVerify: false, minContextSlot: BigInt(review.bookSlot) }).send(rpcOptions),
    rpc.getFeeForMessage(Buffer.from(compiled.messageBytes).toString('base64') as TransactionMessageBytesBase64, { commitment: 'confirmed', minContextSlot: BigInt(review.bookSlot) }).send(rpcOptions),
  ]);

  if (simulation.value.err) {
    if (simulation.value.err === 'AccountNotFound' || simulation.value.err === 'InsufficientFundsForFee') {
      throw new OrderReviewError('This wallet needs SOL for network fees and a funded Phoenix cross-margin account.', 422);
    }
    throw new OrderReviewError('Phoenix rejected the simulation. Check this wallet’s Phoenix account, collateral, and current liquidity.', 422);
  }
  if (Date.now() >= (review.expiresAt ?? 0) || fee.value === null) {
    throw new OrderReviewError('This transaction expired during simulation. Load a new live snapshot.');
  }
  return {
    authority, signerPublicKey: Buffer.from(getAddressEncoder().encode(authority)).toString('base64'), transaction,
    networkFeeLamports: String(fee.value), simulationSlot: String(simulation.context.slot),
  };
}
