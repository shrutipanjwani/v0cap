import { baseLots, buildCancelAllIx, buildPlacePostOnlyOrderIx, OrderFlags, Side, ticks, usdToQuoteLots } from '@ellipsis-labs/rise';
import { address, appendTransactionMessageInstructions, compileTransaction, createTransactionMessage,
  setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, type BlockhashLifetimeConstraint, type Instruction } from '@solana/kit';
import { createOrderJournal } from '@market-reps/execution';
import { recordMakerIntents } from '@market-reps/execution/phoenix';
import { loadMaker } from './maker-artifact.ts';
import type { MakerDecision, MakerEvent, MakerTerms, PaperStreamLock } from '@market-reps/execution/phoenix';

type Accounts = Omit<Parameters<typeof buildPlacePostOnlyOrderIx>[0], 'orderPacket'>;
export type MakerVenue = {
  symbol: string; tickSize: number; baseLotsDecimals: number; marketPubkey: string;
  accounts: { trader: string; traderAccount: string; perpAssetMap: string; orderbook: string; splineCollection: string;
    globalTraderIndex: readonly string[]; activeTraderBuffer: readonly string[]; programAddress: string;
    logAuthorityAddress: string; globalConfigurationAddress: string };
};

export async function openUnsignedMaker(directory: string, digest: string, lock: PaperStreamLock, venue: MakerVenue,
  cluster: 'phoenix' | 'litesvm' = 'phoenix') {
  const { manifest, decide } = await loadMaker(directory, digest, lock);
  const terms = manifest.terms;
  if (venue.symbol !== terms.symbol || venue.tickSize !== terms.tickSize || venue.baseLotsDecimals !== terms.baseLotsDecimals ||
      (cluster !== 'litesvm' && venue.marketPubkey !== terms.marketPubkey) || venue.accounts.orderbook !== venue.marketPubkey)
    throw new Error('Phoenix market identity or precision differs from the maker terms.');
  const journal = createOrderJournal();
  return { journal, manifest, prepare(event: MakerEvent, lifetime: BlockhashLifetimeConstraint) {
    const decision = decide(event, journal.position);
    const transaction = encodeDecision(terms, venue, decision, lifetime);
    recordMakerIntents(journal, decision.intents);
    return { decision, transaction };
  } };
}

function encodeDecision(terms: MakerTerms, venue: MakerVenue, decision: MakerDecision, lifetime: BlockhashLifetimeConstraint) {
  const accounts = venue.accounts as Accounts;
  const scale = 10n ** BigInt(terms.baseLotsDecimals), tick = BigInt(terms.tickSize) * scale;
  const instructions: Instruction[] = [];
  if (decision.withdraw) instructions.push(buildCancelAllIx({ ...accounts, traderWallet: accounts.trader }));
  for (const intent of decision.intents) {
    const price = BigInt(intent.limitPriceQuoteLotsPerSol), size = BigInt(intent.requestedBaseLots);
    if (size <= 0n || price <= 0n || price % tick || size * price > usdToQuoteLots(terms.quoteUsd) * scale)
      throw new Error('Maker order exceeds its frozen quote budget or precision.');
    instructions.push(buildPlacePostOnlyOrderIx({ ...accounts, orderPacket: {
      side: intent.side === 'buy' ? Side.Bid : Side.Ask, priceInTicks: ticks(price / tick), numBaseLots: baseLots(size),
      clientOrderId: BigInt(intent.clientOrderId), orderFlags: OrderFlags.None, slide: false, cancelExisting: false, lastValidSlot: null,
    } }));
  }
  if (!instructions.length) return null;
  const payer = address(accounts.trader);
  const message = setTransactionMessageLifetimeUsingBlockhash(lifetime, setTransactionMessageFeePayer(payer, createTransactionMessage({ version: 0 })));
  return compileTransaction(appendTransactionMessageInstructions(instructions, message));
}
