import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout } from 'node:timers/promises';
import { createSprClient, initializePoseidon, ShieldedKeypair, SigningKey, SOL_MINT } from '@heliuslabs/spr';
import type { Bytes32 } from '@heliuslabs/spr';
import { LocalKeys, SignedTeePolicy, atSlot } from '@heliuslabs/spr/client';
import { depositInstruction, DepositAsset, transactInstruction, TransactWithdrawal } from '@heliuslabs/spr/interface';
import { AssetRegistry, ConfidentialTransfer, decryptToBalances, ProofInputUtxo, WithdrawalTarget } from '@heliuslabs/spr/transaction';
import {
  address, appendTransactionMessageInstructions, createSolanaRpc, createTransactionMessage, getBase64EncodedWireTransaction,
  getSignatureFromTransaction, pipe, setTransactionMessageConfig, setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners, signature,
} from '@solana/kit';
import type { Base64EncodedWireTransaction, Instruction, TransactionSigner } from '@solana/kit';
import type { DevnetSettlementReceipt } from '@market-reps/arena-contract';
import { createPrivacyRingsProbe, devnetGenesis, privacyProgram, stateTree } from './privacy-rings.ts';
import { depositLamports, inspectDevnetLeg, loadRehearsalFile, readSettlementReceipt, rehearsalDirectory, saveRehearsalFile, withdrawalLamports } from './privacy-rehearsal-state.ts';

type PendingTransaction = { signature: string; wire: Base64EncodedWireTransaction; lastValidBlockHeight: string };
type Journal = { wallet: string; deposit?: PendingTransaction; withdrawal?: PendingTransaction };
type Rpc = ReturnType<typeof createSolanaRpc>;

const publicRpc = createSolanaRpc('https://api.devnet.solana.com');
const requestContext = (timeoutMs = 15_000) => ({ abortSignal: AbortSignal.timeout(timeoutMs) });
const sdkContext = (timeoutMs = 15_000) => ({ signal: AbortSignal.timeout(timeoutMs) });
const args = process.argv.slice(2);

class RehearsalError extends Error {}

function wallet() {
  const path = join(rehearsalDirectory, 'wallet.seed');
  try {
    writeFileSync(path, randomBytes(32), { mode: 0o600, flag: 'wx', flush: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size !== 32 || (stat.mode & 0o077)) throw new RehearsalError('The disposable wallet seed must be a private local file.');
  const seed = readFileSync(path);
  try { return ShieldedKeypair.fromKeypair(SigningKey.fromEd25519Bytes(Uint8Array.from(seed) as Bytes32)); }
  finally { seed.fill(0); }
}

async function signLeg(rpc: Rpc, signer: TransactionSigner, instruction: Instruction): Promise<PendingTransaction> {
  if (instruction.programAddress !== privacyProgram) throw new RehearsalError('Unexpected settlement program.');
  const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send(requestContext());
  const signed = await signTransactionMessageWithSigners(
    pipe(
      createTransactionMessage({ version: 1 }),
      message => setTransactionMessageFeePayerSigner(signer, message),
      message => setTransactionMessageLifetimeUsingBlockhash(lifetime, message),
      message => setTransactionMessageConfig({ computeUnitLimit: 450_000, loadedAccountsDataSizeLimit: 64 * 1024 * 1024 }, message),
      message => appendTransactionMessageInstructions([instruction], message),
    ),
  );
  return { signature: getSignatureFromTransaction(signed), wire: getBase64EncodedWireTransaction(signed), lastValidBlockHeight: lifetime.lastValidBlockHeight.toString() };
}

async function finalize(rpc: Rpc, tx: PendingTransaction) {
  const id = signature(tx.signature);
  const status = async () => {
    const response = await rpc.getSignatureStatuses([id], { searchTransactionHistory: true }).send(requestContext());
    const result = response.value[0];
    if (result?.err) throw new RehearsalError(`The recorded devnet transaction failed. Inspect ${id} before starting another rehearsal.`);
    return result;
  };
  const found = await status();
  if (found?.confirmationStatus === 'finalized') return;
  if (!found) {
    const height = await rpc.getBlockHeight({ commitment: 'confirmed' }).send(requestContext());
    if (height > BigInt(tx.lastValidBlockHeight)) throw new RehearsalError(`The recorded devnet transaction expired. Inspect ${id} before starting another rehearsal.`);
    try {
      const sent = await rpc.sendTransaction(tx.wire, { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 3n }).send(requestContext());
      if (sent !== id) throw new RehearsalError('Devnet RPC returned an unexpected transaction signature.');
    } catch (error) {
      if (error instanceof RehearsalError) throw error;
    }
  }
  for (let attempt = 0; attempt < 30; attempt++) {
    await setTimeout(1_500);
    if ((await status())?.confirmationStatus === 'finalized') return;
  }
  throw new RehearsalError(`Finality is pending for ${id}. Rerun to reconcile the recorded transaction.`);
}

let stage = 'checking configuration';
async function run() {
  if (args.length !== 1 || !['--preview', '--send-devnet'].includes(args[0])) throw new RehearsalError('Choose --preview or --send-devnet.');
  const submit = args[0] === '--send-devnet';
  const key = process.env.V0CAP_HELIUS_DEVNET_API_KEY?.trim() || process.env.HELIUS_DEVNET_API_KEY?.trim();
  if (submit && !key) throw new RehearsalError('Set HELIUS_DEVNET_API_KEY in the local .env to enable devnet settlement.');
  const deployment = await createPrivacyRingsProbe()();
  if (deployment.status !== 'verified') throw new RehearsalError('Solana devnet and the Privacy Rings deployment could not be pinned.');
  await initializePoseidon();
  mkdirSync(rehearsalDirectory, { recursive: true, mode: 0o700 });
  const owner = wallet();
  const signer = owner.toSolanaSigner();
  const shielded = owner.shieldedAddress();
  const deposit = await depositInstruction({ tree: address(stateTree), depositor: signer, deposits: [{
    asset: DepositAsset.sol(), viewTag: shielded.confidentialViewTag(), recipientOwnerHash: shielded.ownerHash(), amount: depositLamports,
  }] });
  if (!submit) {
    stage = 'signing the devnet deposit preview';
    const tx = await signLeg(publicRpc, signer, deposit);
    const balance = await publicRpc.getBalance(signer.address, { commitment: 'finalized' }).send(requestContext());
    console.log(JSON.stringify({ status: 'preview-signed', cluster: 'devnet', wallet: signer.address, availableLamports: balance.value.toString(),
      program: deposit.programAddress, depositLamports: depositLamports.toString(), previewSignature: tx.signature }));
    return;
  }

  const lock = new DatabaseSync(join(rehearsalDirectory, 'rehearsal.sqlite'));
  try {
    try { lock.exec('BEGIN IMMEDIATE'); }
    catch { throw new RehearsalError('The devnet rehearsal already has an active lock.'); }
    const completed = readSettlementReceipt();
    if (completed) { console.log(JSON.stringify(completed)); return; }
    const journal: Journal = loadRehearsalFile('journal.json') ?? { wallet: signer.address };
    if (journal.wallet !== signer.address) throw new RehearsalError('The rehearsal journal belongs to a different disposable wallet.');
    const helius = new URL('https://devnet.helius-rpc.com');
    if (!key) throw new RehearsalError('A Helius devnet API key is required.');
    helius.searchParams.set('api-key', key);
    stage = 'authenticating the devnet indexer and attesting the prover';
    const client = await createSprClient({ solanaRpcUrl: helius, commitment: 'finalized', tree: address(stateTree), proverTee: SignedTeePolicy.forNetwork('devnet') });
    const rpc = client.solanaRpc;
    if (await rpc.getGenesisHash().send(requestContext()) !== devnetGenesis) throw new RehearsalError('The configured RPC did not verify as Solana devnet.');
    await client.getUserRecords([signer.address], undefined, sdkContext());
    await client.attestProver(sdkContext(45_000));
    await client.checkProverProvingKeys(sdkContext(45_000));
    console.log('Devnet indexer and signed prover policy verified.');

    if (!journal.deposit) {
      stage = 'checking disposable wallet funds';
      const { value: available } = await rpc.getBalance(signer.address, { commitment: 'finalized' }).send(requestContext());
      if (available < 50_000_000n) throw new RehearsalError(`Fund the disposable devnet wallet ${signer.address} with at least 0.05 devnet SOL.`);
      stage = 'signing the devnet deposit';
      journal.deposit = await signLeg(rpc, signer, deposit);
      saveRehearsalFile('journal.json', journal);
    }
    stage = 'finalizing and reconciling the deposit';
    await finalize(rpc, journal.deposit);
    const deposited = await inspectDevnetLeg(rpc, signer.address, journal.deposit.signature, depositLamports);
    console.log(`Devnet deposit finalized at slot ${deposited.slot}.`);
    const assets = new AssetRegistry();
    const readShielded = async (tx: { signature: string; slot: number }) => {
      const response = await client.getShieldedTransactionsBySignature(signature(tx.signature), atSlot(BigInt(tx.slot)), sdkContext(60_000));
      return (await decryptToBalances({ keypair: owner, registry: assets,
        transactions: response.transactions.map(row => row.transaction) })).balance(SOL_MINT);
    };
    const depositBalance = await readShielded(deposited);
    if (depositBalance.amount !== depositLamports || depositBalance.utxos.length !== 1) throw new RehearsalError('The locally decrypted deposit does not match the finalized SOL deposit.');

    if (!journal.withdrawal) {
      stage = 'proving and signing the devnet withdrawal';
      const transfer = new ConfidentialTransfer(shielded, [ProofInputUtxo.fromKeypair(depositBalance.utxos[0], owner)], signer.address);
      transfer.withdraw(SOL_MINT, withdrawalLamports, WithdrawalTarget.sol({ recipient: signer.address }));
      const keys = LocalKeys.fromKeypair(owner, client.proofService);
      try {
        const data = await client.proveTransact(transfer.sign(owner, assets), keys, undefined, sdkContext(120_000));
        const instruction = await transactInstruction({ payer: signer, ownerSigners: [signer], inputTree: client.tree,
          outputTree: client.tree, withdrawal: TransactWithdrawal.sol({ recipient: signer.address }), data });
        journal.withdrawal = await signLeg(rpc, signer, instruction);
        saveRehearsalFile('journal.json', journal);
      } finally { keys.destroy(); }
    }
    stage = 'finalizing and reconciling the withdrawal';
    await finalize(rpc, journal.withdrawal);
    const withdrawn = await inspectDevnetLeg(rpc, signer.address, journal.withdrawal.signature, -withdrawalLamports);
    const balanceAfter = await readShielded(withdrawn);
    if (balanceAfter.amount !== depositLamports - withdrawalLamports || balanceAfter.utxos.length !== 1) {
      throw new RehearsalError('The locally decrypted withdrawal change does not match the intended settlement.');
    }
    const receipt: DevnetSettlementReceipt = { protocol: 'v0cap-privacy-rings-devnet-v1', cluster: 'devnet', wallet: signer.address,
      deposit: deposited, withdrawal: withdrawn, shieldedAfterDepositLamports: Number(depositBalance.amount),
      shieldedAfterWithdrawLamports: Number(balanceAfter.amount) };
    saveRehearsalFile('receipt.json', receipt);
    console.log(JSON.stringify(receipt));
  } finally {
    lock.close();
  }
}

try { await run(); }
catch (error) {
  console.error(error instanceof RehearsalError ? error.message : `Devnet rehearsal paused while ${stage} (${error instanceof Error ? error.name : 'unknown error'}).`);
  process.exitCode = 1;
}
