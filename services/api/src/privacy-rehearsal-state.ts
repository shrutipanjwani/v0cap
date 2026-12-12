import { randomUUID } from 'node:crypto';
import { address, createSolanaRpc, isAddress, isSignature, signature } from '@solana/kit';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DevnetSettlementLeg, DevnetSettlementReceipt } from '@market-reps/arena-contract';
import { devnetGenesis, privacyProgram, solInterface } from './privacy-rings.ts';

export const rehearsalDirectory = fileURLToPath(new URL('../../../.market-reps/privacy-rings/devnet/', import.meta.url));
export const depositLamports = 10_000_000n;
export const withdrawalLamports = 4_000_000n;

export function loadRehearsalFile<T>(name: string): T | undefined {
  try { return JSON.parse(readFileSync(join(rehearsalDirectory, name), 'utf8')) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

export function saveRehearsalFile(name: string, contents: unknown) {
  const path = join(rehearsalDirectory, name);
  const temporary = path + '.' + randomUUID();
  writeFileSync(temporary, JSON.stringify(contents) + '\n', { mode: 0o600, flag: 'wx', flush: true });
  renameSync(temporary, path);
}

export function readSettlementReceipt() {
  const value = loadRehearsalFile<DevnetSettlementReceipt>('receipt.json');
  if (!value || value.protocol !== 'v0cap-privacy-rings-devnet-v1' || value.cluster !== 'devnet' ||
    typeof value.wallet !== 'string' || !isAddress(value.wallet) ||
    value.shieldedAfterDepositLamports !== Number(depositLamports) ||
    value.shieldedAfterWithdrawLamports !== Number(depositLamports - withdrawalLamports)) return;
  const signatures = [value.deposit, value.withdrawal];
  if (!signatures.every(row => row && typeof row.signature === 'string' && isSignature(row.signature) && Number.isSafeInteger(row.slot) && row.slot > 0
    && Number.isSafeInteger(row.feeLamports) && row.feeLamports >= 0)) return;
  if (value.withdrawal.slot <= value.deposit.slot || value.deposit.interfaceDeltaLamports !== Number(depositLamports) ||
    value.withdrawal.interfaceDeltaLamports !== -Number(withdrawalLamports)) return;
  return value;
}

export async function inspectDevnetLeg(rpc: ReturnType<typeof createSolanaRpc>, wallet: string, txSignature: string, expectedInterfaceDelta: bigint): Promise<DevnetSettlementLeg> {
  const tx = await rpc.getTransaction(signature(txSignature), { commitment: 'finalized', maxSupportedTransactionVersion: 1, encoding: 'jsonParsed' })
    .send({ abortSignal: AbortSignal.timeout(10_000) });
  if (!tx?.meta || tx.meta.err !== null) throw new Error('Settlement transaction is not finalized successfully.');
  const { accountKeys, instructions } = tx.transaction.message;
  const vaultIndex = accountKeys.findIndex(key => key.pubkey === address(solInterface));
  const signer = accountKeys[0];
  if (tx.transaction.signatures[0] !== txSignature || !signer || signer.pubkey !== wallet || !signer.signer || vaultIndex < 0 ||
    !instructions.some(instruction => instruction.programId === privacyProgram)) throw new Error('Settlement signer or Privacy Rings accounts could not be verified.');
  const { preBalances, postBalances, fee } = tx.meta;
  const delta = (index: number) => postBalances[index] - preBalances[index];
  if (delta(vaultIndex) !== expectedInterfaceDelta) throw new Error('The finalized SOL interface delta differs from the intended amount.');
  return { signature: txSignature, slot: Number(tx.slot), feeLamports: Number(fee), publicDeltaLamports: Number(delta(0)),
    interfaceDeltaLamports: Number(delta(vaultIndex)) };
}

let verified: { receipt: DevnetSettlementReceipt; checkedAt: number } | undefined;

export async function verifiedDevnetSettlement(wallet: string) {
  const receipt = readSettlementReceipt();
  if (!receipt || receipt.wallet !== wallet) return;
  if (verified && Date.now() - verified.checkedAt < 60_000 && JSON.stringify(receipt) === JSON.stringify(verified.receipt)) return receipt;
  const rpc = createSolanaRpc('https://api.devnet.solana.com');
  try {
    const [genesis, deposit, withdrawal] = await Promise.all([
      rpc.getGenesisHash().send({ abortSignal: AbortSignal.timeout(5_000) }),
      inspectDevnetLeg(rpc, receipt.wallet, receipt.deposit.signature, depositLamports),
      inspectDevnetLeg(rpc, receipt.wallet, receipt.withdrawal.signature, -withdrawalLamports),
    ]);
    const recorded = [receipt.deposit, receipt.withdrawal];
    if (genesis === devnetGenesis && [deposit, withdrawal].every((leg, index) => leg.slot === recorded[index].slot &&
      leg.feeLamports === recorded[index].feeLamports && leg.publicDeltaLamports === recorded[index].publicDeltaLamports)) {
      verified = { receipt, checkedAt: Date.now() };
      return receipt;
    }
  } catch { return; }
}
