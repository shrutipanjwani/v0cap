import { createHash } from 'node:crypto';
import { getBase58Encoder } from '@solana/kit';
import { spotPools } from './spot-trades.ts';

export const nativePools = spotPools.map(pool => ({ ...pool, ...(pool.venue === 'Raydium' ? {
  program: 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK',
  baseVault: '4ct7br2vTPzfdmY3S5HLtTxcGSBfn6pnw98hsS6v359A', quoteVault: '5it83u57VRrVgc51oNV19TTmAJuffPx5GtGwQr7gQNUo',
} : {
  program: 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc',
  baseVault: 'EUuUbDcafPrmVTD5M6qoJAoyyNbihBhugADAxRMn5he9', quoteVault: '2WLWEuKDgkDUccTpbwYp1GToYktiSB1cXvreHUwiSUVP',
}) }));

const baseMint = 'So11111111111111111111111111111111111111112';
const quoteMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const base58 = getBase58Encoder();
const swaps = new Set(['swap', 'swap_v2'].map(method => createHash('sha256').update(`global:${method}`).digest('hex').slice(0, 16)));

type NativePool = (typeof nativePools)[number];
type Instruction = { programId: string; accounts?: string[]; data?: string };
type TokenBalance = { accountIndex: number; mint: string; owner?: string; uiTokenAmount: { amount: string; decimals: number } };
export type NativeTransaction = {
  slot: number; blockTime: number | null;
  transaction: { signatures: string[]; message: { accountKeys: { pubkey: string }[]; instructions: Instruction[] } };
  meta: { err: unknown; preTokenBalances?: TokenBalance[]; postTokenBalances?: TokenBalance[]; innerInstructions?: { instructions: Instruction[] }[] } | null;
};

export function decodeNativeSwap(pool: NativePool, signature: string, expectedSlot: number, tx: NativeTransaction) {
  if (tx.slot !== expectedSlot || tx.blockTime === null || !Number.isSafeInteger(tx.blockTime) || tx.blockTime <= 0 ||
      tx.meta?.err !== null || !tx.transaction.signatures.includes(signature)) return;
  const { accountKeys, instructions } = tx.transaction.message;
  const calls = [...instructions, ...(tx.meta.innerInstructions ?? []).flatMap(group => group.instructions)]
    .filter(instruction => instruction.programId === pool.program && instruction.accounts?.includes(pool.address));
  const [swap] = calls;
  if (calls.length !== 1 || !swap.data || !swap.accounts?.includes(pool.baseVault) || !swap.accounts.includes(pool.quoteVault)) return;
  if (!swaps.has(Buffer.from(base58.encode(swap.data)).subarray(0, 8).toString('hex'))) return;

  function delta(vault: string, mint: string, decimals: number) {
    const index = accountKeys.findIndex(key => key.pubkey === vault);
    if (index < 0) return;
    const before = tx.meta?.preTokenBalances?.find(balance => balance.accountIndex === index);
    const after = tx.meta?.postTokenBalances?.find(balance => balance.accountIndex === index);
    if (!before || !after || [before, after].some(balance => balance.mint !== mint || balance.owner !== pool.address ||
        balance.uiTokenAmount.decimals !== decimals || !/^\d+$/.test(balance.uiTokenAmount.amount))) return;
    return BigInt(after.uiTokenAmount.amount) - BigInt(before.uiTokenAmount.amount);
  }

  const baseDelta = delta(pool.baseVault, baseMint, 9);
  const quoteDelta = delta(pool.quoteVault, quoteMint, 6);
  if (baseDelta === undefined || quoteDelta === undefined || baseDelta === 0n || quoteDelta === 0n || (baseDelta > 0n) === (quoteDelta > 0n)) return;
  return { pool: pool.address, venue: pool.venue, signature, slot: expectedSlot, eventAt: tx.blockTime * 1_000,
    side: baseDelta < 0n ? 'buy' : 'sell', baseAtoms: (baseDelta < 0n ? -baseDelta : baseDelta).toString(),
    quoteAtoms: (quoteDelta < 0n ? -quoteDelta : quoteDelta).toString() };
}
