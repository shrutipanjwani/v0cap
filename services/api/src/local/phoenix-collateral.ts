import assert from 'node:assert/strict';
import { address } from '@solana/kit';
import { buildNativeSolDepositFlow, buildWithdrawSpotCollateralFlow, decodeGlobalConfiguration, GLOBAL_FEATURE_NATIVE_SOL_COLLATERALS } from '@ellipsis-labs/rise';
import type { Authority, PhoenixInstructionClient } from '@ellipsis-labs/rise';
import { resolveSdkLocalnetProgramPaths, SdkLocalnetContext } from '@ellipsis-labs/rise/litesvm';
import { readPhoenixSolCollateral } from '../phoenix-devnet.ts';

const paths = resolveSdkLocalnetProgramPaths();
const context = await SdkLocalnetContext.builder(paths).build();
const fixture = context.fixture;
const configuration = decodeGlobalConfiguration(context.accountData(address(fixture.addresses.globalConfig)));
assert.ok(configuration.nativeSolSpotMetadata.isActive && (configuration.featureSet & GLOBAL_FEATURE_NATIVE_SOL_COLLATERALS));
const actor = context.getActor('taker0');
const source = actor.pubkey as Authority;
const trader = address(actor.traderAccount);

const client = {
  addresses: {
    phoenixProgramAddress: address(fixture.programs.phoenixEternal),
    logAuthorityAddress: address(fixture.addresses.logAuthority),
    globalConfigurationAddress: address(fixture.addresses.globalConfig),
    usdcMintAddress: context.fakeUsdcMint(),
    emberStateAddress: address(fixture.addresses.emberState),
  } as PhoenixInstructionClient['addresses'],
  fetchAccount: async key => ({ data: context.accountData(key) }),
} satisfies PhoenixInstructionClient;

const amount = 4_000_000n;
const before = readPhoenixSolCollateral(context.accountData(trader), source, trader);
function traderLamportsAboveRent() {
  const account = context.vm.getAccount(trader);
  assert.ok(account.exists);
  assert.equal(account.programAddress, fixture.programs.phoenixEternal);
  return account.lamports - context.vm.minimumBalanceForRentExemption(BigInt(account.data.length));
}
const beforePhysical = traderLamportsAboveRent();
const sourceBefore = context.vm.getBalance(address(source));
const flow = await buildNativeSolDepositFlow({ authority: source, lamports: amount, traderPdaIndex: 0, subaccountIndex: 0 }, client);
assert.equal(flow.traderAccount, trader);
await context.trySend(flow.instructions, actor);
const after = readPhoenixSolCollateral(context.accountData(trader), source, trader);
const afterPhysical = traderLamportsAboveRent();
const sourceAfter = context.vm.getBalance(address(source));
assert.equal(after - before, amount);
assert.equal(afterPhysical - beforePhysical, amount);
assert.ok(sourceBefore !== null && sourceAfter !== null && sourceBefore - sourceAfter >= amount);
const recipient = await context.addSigner('collateral-return', 1_000_000n);
assert.notEqual(recipient, source);
const recipientBefore = context.vm.getBalance(recipient);
assert.ok(recipientBefore !== null);
const withdrawal = await buildWithdrawSpotCollateralFlow({
  authority: source, asset: 'SOL', destination: recipient, action: { kind: 'withoutExcess', amount },
}, client);
assert.equal(withdrawal.traderAccount, trader);
assert.equal(withdrawal.destination, recipient);
await context.trySend(withdrawal.instructions, actor);
const finalCollateral = readPhoenixSolCollateral(context.accountData(trader), source, trader);
assert.equal(finalCollateral, before);
assert.equal(traderLamportsAboveRent(), beforePhysical);
const recipientAfter = context.vm.getBalance(recipient);
assert.ok(recipientAfter !== null);
assert.equal(recipientAfter - recipientBefore, amount);
console.log(JSON.stringify({ network: 'LiteSVM', phoenixProgram: fixture.programs.phoenixEternal, trader,
  priorCollateralLamports: before.toString(), creditedLamports: (after - before).toString(), actualLamportsAboveRentDelta: (afterPhysical - beforePhysical).toString(),
  returnedLamports: (recipientAfter - recipientBefore).toString(), finalCollateralLamports: finalCollateral.toString(),
  slot: context.vm.getClock().slot.toString() }));
