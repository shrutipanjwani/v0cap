import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AccountRole, address, type Address } from '@solana/kit';
import { collateralVault, collateralCommitment, verifyReadyGrant, releaseLamports } from '../collateral-vault.ts';
import { getCreateAccountInstruction, getTransferSolInstruction, SYSTEM_PROGRAM_ADDRESS } from '@solana-program/system';
import {
  buildSpotDepositSinkFlow,
  buildWithdrawSpotCollateralFlow,
  type Authority,
  type PhoenixInstructionClient,
} from '@ellipsis-labs/rise';
import { LocalnetTransactionError, resolveSdkLocalnetProgramPaths, SdkLocalnetContext } from '@ellipsis-labs/rise/litesvm';
import { document, sha256 } from '@market-reps/execution';
import type { Thesis } from '@market-reps/arena-contract';
import { openSolArena } from '../sol-arena.ts';
import { readPhoenixSolCollateral } from '../phoenix-devnet.ts';

const [arenaDirectory, thesisId, runId, programFile] = process.argv.slice(2);
if (!programFile) throw new Error('Supply the Arena directory, thesis ID, frozen SOL run ID and guard SBF file.');
async function loadFrozen() {
  const db = new DatabaseSync(join(arenaDirectory, 'theses.sqlite'), { readOnly: true });
  const arena = openSolArena(arenaDirectory);
  try {
    const stored = db.prepare('SELECT payload FROM theses WHERE id=?').get(thesisId);
    assert.ok(stored);
    const { thesis } = JSON.parse(String(stored.payload)) as { thesis: Thesis };
    for (const variant of thesis.variants) {
      const frozen = await arena.releaseBinding(thesisId, variant, runId);
      if (frozen) return frozen;
    }
    throw new Error('Select a reconciled run with matching frozen rules.');
  } finally {
    db.close();
    arena.close();
  }
}
const frozen = await loadFrozen();
const context = await SdkLocalnetContext.builder(resolveSdkLocalnetProgramPaths()).build();
const owner = context.getActor('taker0');
const ownerKey = context.getSigner(owner.seed);
const relay = context.getActor('taker1');
const outsider = context.getActor('orderbookTrader');
const state = await context.addSigner('allocation-state', 0n);
const program = await context.addSigner('allocation-program', 0n);
context.vm.addProgram(program, await readFile(programFile));
const vault = await collateralVault(program, state);
const venue = address(context.fixture.programs.phoenixEternal);
const addresses = {
  phoenixProgramAddress: venue,
  logAuthorityAddress: address(context.fixture.addresses.logAuthority),
  globalConfigurationAddress: address(context.fixture.addresses.globalConfig),
  usdcMintAddress: context.fakeUsdcMint(),
  emberStateAddress: address(context.fixture.addresses.emberState),
} as PhoenixInstructionClient['addresses'];
const client = {
  addresses,
  fetchAccount: async (key) => ({ data: context.accountData(key) }),
} satisfies PhoenixInstructionClient;
const authority = vault as Authority;
const amount = releaseLamports;
const expiry = context.vm.getClock().slot + 500n;
const sink = await buildSpotDepositSinkFlow({ authority, payer: ownerKey.address as Authority, asset: 'SOL' }, client);
const trader = sink.traderAccount;
const registered = await context.addPdaTrader(vault, 0n);
assert.equal(registered.traderAccount, trader);
assert.equal(sink.destination, trader);
const review = {
  protocol: 'v0cap-collateral-release-v1',
  cluster: 'phoenix-litesvm' as const,
  salt: randomBytes(32).toString('hex'),
  frozen,
  owner: owner.pubkey,
  returnWallet: owner.pubkey,
  relay: relay.pubkey,
  program,
  state,
  venue,
  trader,
  amount: String(amount),
  expiry: String(expiry),
};
const binding = collateralCommitment(review);
assert.equal(binding, sha256(document(review)));
const meta = (key: string, role: AccountRole = AccountRole.READONLY) => ({ address: address(key), role });
const writable = AccountRole.WRITABLE,
  signer = AccountRole.READONLY_SIGNER;
const stateSize = 145;
const initData = Buffer.alloc(49);
Buffer.from(binding, 'hex').copy(initData, 1);
initData.writeBigUInt64LE(amount, 33);
initData.writeBigUInt64LE(expiry, 41);
const initialize = {
  programAddress: program,
  accounts: [meta(owner.pubkey, signer), meta(state, AccountRole.WRITABLE_SIGNER), meta(relay.pubkey), meta(venue)],
  data: initData,
};
await context.trySend(
  [
    getCreateAccountInstruction({
      payer: ownerKey,
      newAccount: context.getSigner('allocation-state'),
      programAddress: program,
      space: stateSize,
      lamports: context.vm.minimumBalanceForRentExemption(BigInt(stateSize)),
    }),
    initialize,
    ...sink.beforeInstructions,
  ],
  owner,
);
const granted = context.accountData(state);
assert.equal(granted[0], 1);
assert.equal(Buffer.from(granted.subarray(65, 97)).toString('hex'), binding);
const opening = { cluster: review.cluster, salt: review.salt, frozen, owner: owner.pubkey, venue, program, state, trader };
const ready = () => verifyReadyGrant(Buffer.from(context.accountData(state)), context.vm.getClock().slot, opening);
assert.deepEqual(ready(), { commitment: binding, relay: relay.pubkey, expirySlot: String(expiry) });
assert.equal(verifyReadyGrant(Buffer.from(granted), expiry, opening), undefined);
assert.equal(verifyReadyGrant(Buffer.from(granted), 0n, { ...opening, owner: outsider.pubkey }), undefined);
assert.equal(verifyReadyGrant(Buffer.from(granted), 0n, { ...opening, frozen: { ...frozen, run: 'different' } }), undefined);
const collateral = () => readPhoenixSolCollateral(context.accountData(trader), authority, trader);
const balance = (key: Address) => context.vm.getBalance(key) ?? 0n;
const before = collateral();
const traderBefore = balance(trader);
const [sync] = sink.afterInstructions;
assert.equal(sink.afterInstructions.length, 1);
const withdrawal = await buildWithdrawSpotCollateralFlow(
  { authority, asset: 'SOL', destination: ownerKey.address, action: { kind: 'withoutExcess', amount } },
  client,
);
assert.equal(withdrawal.instructions.length, 1);
function transition(
  op: number,
  actor: string,
  accounts: readonly { address: Address; role: AccountRole }[],
  hash = binding,
) {
  return {
    programAddress: program,
    accounts: [
      meta(actor, signer),
      meta(state, writable),
      meta(vault, writable),
      meta(SYSTEM_PROGRAM_ADDRESS),
      ...accounts.map((a) => (a.address === vault ? meta(vault, writable) : a)),
    ],
    data: Buffer.concat([Buffer.from([op]), Buffer.from(hash, 'hex')]),
  };
}
const release = transition(1, relay.pubkey, sync.accounts);
const redeem = transition(2, relay.pubkey, withdrawal.named.withdraw.accounts);
const fund = getTransferSolInstruction({ source: ownerKey, destination: vault, amount });
await context.trySend([fund], owner);
const reject = async (ix: typeof release, actor = relay, failedSync = false) => {
  context.vm.expireBlockhash();
  const snapshot = [balance(vault), balance(trader), collateral(), context.accountData(state)[0]];
  await assert.rejects(context.trySend([ix], actor), (error: unknown) => {
    assert.ok(error instanceof LocalnetTransactionError && error.metadata);
    const logs = error.metadata.meta().logs();
    assert.ok(logs.some(line => line.startsWith('Program ' + program + ' failed:')));
    if (failedSync) {
      assert.ok(logs.includes('Program ' + SYSTEM_PROGRAM_ADDRESS + ' success'));
      assert.ok(logs.some(line => line.startsWith('Program ' + venue + ' failed:')));
    }
    return true;
  });
  assert.deepEqual([balance(vault), balance(trader), collateral(), context.accountData(state)[0]], snapshot);
};
await reject(redeem);
await reject(transition(1, outsider.pubkey, sync.accounts), outsider);
await reject(transition(1, relay.pubkey, sync.accounts, '00'.repeat(32)));
const wrongConfig = sync.accounts.map((account, index) => (index === 2 ? meta(outsider.pubkey, writable) : account));
await reject(transition(1, relay.pubkey, wrongConfig), relay, true);
await context.trySend([release], relay);
assert.equal(context.accountData(state)[0], 2);
assert.equal(ready(), undefined);
assert.equal(collateral() - before, amount);
assert.equal(balance(trader) - traderBefore, amount);
assert.equal(balance(vault), 0n);
context.vm.expireBlockhash();
await context.trySend([fund], owner);
await reject(release);
const refund = transition(3, owner.pubkey, []);
refund.accounts[0] = meta(owner.pubkey, AccountRole.WRITABLE_SIGNER);
await context.trySend([refund], owner);
assert.equal(context.accountData(state)[0], 2);
assert.equal(balance(vault), 0n);
const redirected = await buildWithdrawSpotCollateralFlow(
  { authority, asset: 'SOL', destination: address(outsider.pubkey), action: { kind: 'withoutExcess', amount } },
  client,
);
await reject(transition(2, relay.pubkey, redirected.named.withdraw.accounts));
const ownerBefore = balance(ownerKey.address);
await context.trySend([redeem], relay);
assert.equal(context.accountData(state)[0], 3);
assert.equal(balance(ownerKey.address) - ownerBefore, amount);
assert.equal(balance(trader), traderBefore);
assert.equal(collateral(), before);
await reject(redeem);
const result = {
  network: 'phoenix-litesvm',
  program,
  state,
  vault,
  frozen,
  binding,
  creditedLamports: String(amount),
  returnedLamports: String(balance(ownerKey.address) - ownerBefore),
  initialCollateral: String(before),
  finalCollateral: String(collateral()),
  releaseReplayRejected: true,
  returnReplayRejected: true,
  redirectRejected: true,
  failedSyncRolledBack: true,
};
const receipts = join(arenaDirectory, 'collateral-receipts');
await mkdir(receipts, { mode: 0o700, recursive: true });
const receipt = join(receipts, binding + '.json');
await writeFile(receipt, document({ review, result }), { flag: 'wx', mode: 0o600, flush: true });
console.log(JSON.stringify({ ...result, receipt }));
