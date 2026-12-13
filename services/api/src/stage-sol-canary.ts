import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  address, appendTransactionMessageInstructions, compileTransaction, createSolanaRpc, createTransactionMessage,
  getAddressDecoder, getTransactionSize, lamports, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
  type BlockhashLifetimeConstraint, type Instruction, type TransactionMessageBytesBase64,
} from '@solana/kit';
import { LiteSVM, FailedTransactionMetadata, Rent } from 'litesvm';
import { canaryDeployment } from './sol-canary-deployment.ts';
import { reviewCanaryRelease, deploymentLoader } from './sol-canary-release.ts';

const [destination, elfPath, proofPath, wallet, programId, relayId] = process.argv.slice(2);
if (!relayId || process.argv.length !== 8) throw new Error('Supply a new staging directory, ELF, scoped receipt, owner, program and relay public addresses.');
const owner = address(wallet);
const program = address(programId);
const relay = address(relayId);
assert.equal(new Set([owner, program, relay]).size, 3);
const proofBytes = await readFile(proofPath);
const release = await reviewCanaryRelease(elfPath, proofPath);
const elf = await readFile(elfPath);
assert.equal(createHash('sha256').update(elf).digest('hex'), release.binarySha256);
const proof = JSON.parse(proofBytes.toString('utf8'));
assert.equal(proof.scopedAuthority.binarySha256, release.binarySha256);
assert.equal(proof.artifactSha256, release.strategyDigest);
const rpc = createSolanaRpc(process.env.MARKET_REPS_SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com');
const options = () => ({ abortSignal: AbortSignal.timeout(10000) });
const commitment = 'finalized' as const;
const rent = (size: number) => rpc.getMinimumBalanceForRentExemption(BigInt(size), { commitment }).send(options());
const [bufferRent, relayRent, { value: lifetime }] = await Promise.all([rent(37 + elf.length), rent(0),
  rpc.getLatestBlockhash({ commitment }).send(options())]);
const plan = await canaryDeployment(elf, owner, program, { buffer: bufferRent, program: BigInt(release.programRentLamports) });
const { value: [payer, deployed, data, buffer, relayAccount, rentAccount], context } = await rpc.getMultipleAccounts(
  [owner, program, plan.programData, plan.buffer, relay, address('SysvarRent111111111111111111111111111111111')],
  { commitment, encoding: 'base64' }).send(options());
if (!payer || !rentAccount || deployed || data || buffer) throw new Error('Missing payer or rent sysvar, or a deployment account already exists. Review existing chain state.');
const compile = (instructions: Instruction[], life: BlockhashLifetimeConstraint) => compileTransaction(
  appendTransactionMessageInstructions(instructions, setTransactionMessageLifetimeUsingBlockhash(life,
    setTransactionMessageFeePayer(owner, createTransactionMessage({ version: 0 })))));
const vm = new LiteSVM().withSigverify(false);
const rawRent = Buffer.from(rentAccount.data[0], 'base64');
vm.setRent(new Rent(rawRent.readBigUInt64LE(), rawRent.readDoubleLE(8), rawRent[16]));
assert.equal(vm.minimumBalanceForRentExemption(BigInt(37 + elf.length)), bufferRent);
vm.airdrop(owner, lamports(1_000_000_000n));
vm.warpToSlot(1n);
const feeQuotes = new Map<number, bigint>();
let fees = 0n;
const instructions = [];
for (const step of plan.steps) {
  const tx = compile(step.instructions, lifetime);
  const signatures = Object.values(tx.signatures);
  assert.ok(signatures.every(s => s === null) && getTransactionSize(tx) <= 1232);
  if (!feeQuotes.has(signatures.length)) {
    const message = Buffer.from(tx.messageBytes).toString('base64') as TransactionMessageBytesBase64;
    const { value: fee } = await rpc.getFeeForMessage(message, { commitment }).send(options());
    if (fee === null) throw new Error('Deployment fee quote expired.');
    feeQuotes.set(signatures.length, fee);
  }
  fees += feeQuotes.get(signatures.length)!;
  const result = vm.sendTransaction(compile(step.instructions, { blockhash: vm.latestBlockhash(), lastValidBlockHeight: 150n }));
  if (result instanceof FailedTransactionMetadata) throw new Error('Local loader rejected ' + step.name + ': ' + result.toString());
  if (step.name === 'deploy' || step.name === 'make-immutable') {
    const executable = vm.getAccount(program);
    const storage = vm.getAccount(plan.programData);
    assert.ok(executable.exists && storage.exists && executable.executable);
    assert.equal(executable.programAddress, deploymentLoader);
    assert.equal(storage.programAddress, deploymentLoader);
    const header = Buffer.from(executable.data);
    const loaded = Buffer.from(storage.data);
    assert.equal(header.readUInt32LE(), 2);
    assert.equal(getAddressDecoder().decode(header.subarray(4)), plan.programData);
    assert.equal(loaded.readUInt32LE(), 3);
    assert.deepEqual(loaded.subarray(45), elf);
    assert.equal(loaded[12], step.name === 'deploy' ? 1 : 0);
    if (step.name === 'deploy') {
      assert.equal(getAddressDecoder().decode(loaded.subarray(13, 45)), owner);
      vm.warpToSlot(2n);
    }
  }
  instructions.push({ step: step.name, requiredSigners: Object.keys(tx.signatures), instructions: step.instructions.map(ix => ({
    program: ix.programAddress, accounts: ix.accounts?.map(a => ({ address: a.address, role: a.role })),
    dataBase64: Buffer.from(ix.data ?? []).toString('base64'),
  })) });
}
assert.equal(vm.getBalance(plan.buffer) ?? 0n, 0n);
const deploymentRent = BigInt(release.deploymentRentLamports);
const deployment = deploymentRent + fees;
const report = {
  status: 'staged-unsigned', cluster: release.cluster, finalizedSlot: String(context.slot),
  owner, relay, program, programData: plan.programData, uploadBuffer: plan.buffer,
  guardSha256: release.binarySha256, strategyDigest: release.strategyDigest,
  binaryBytes: elf.length, transactions: plan.steps.length, host: 'local Mac', workerMode: '--unsigned',
  relayActive: false, observedDeploymentsAtProgramAddress: 0, localLoaderRehearsal: 'verified image and immutable authority',
  walletBalanceLamports: String(payer.lamports), relayBalanceLamports: String(relayAccount?.lamports ?? 0),
  relaySystemAccountRentLamports: String(relayRent), relayOrderFeeReserveLamports: '20000',
  uploadBufferRentLamports: String(bufferRent), finalDeploymentRentLamports: String(deploymentRent),
  estimatedDeploymentFeesLamports: String(fees), estimatedDeploymentTotalLamports: String(deployment),
  deploymentShortfallLamports: String(deployment > payer.lamports ? deployment - payer.lamports : 0n),
  ownerSignatures: 0, mainnetBroadcasts: 0,
};
const temporary = await mkdtemp(destination + '.staging-');
try {
  await writeFile(join(temporary, 'rehearsal.json'), proofBytes, { mode: 0o600 });
  await writeFile(join(temporary, 'guard.so'), elf, { mode: 0o600 });
  await writeFile(join(temporary, 'instructions.json'), JSON.stringify(instructions, null, 2) + '\n', { mode: 0o600 });
  await writeFile(join(temporary, 'review.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  await rename(temporary, destination);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
console.log(JSON.stringify(report, null, 2));
