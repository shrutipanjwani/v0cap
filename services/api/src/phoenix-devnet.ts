import { createHash } from 'node:crypto';
import { collateralVault, verifyReadyGrant } from './collateral-vault.ts';
import { address, createSolanaRpc, getAddressDecoder, getAddressEncoder, getProgramDerivedAddress, isAddress } from '@solana/kit';
import { decodeGlobalConfiguration, decodeTrader, deriveTraderAddresses, GLOBAL_FEATURE_NATIVE_SOL_COLLATERALS, NATIVE_SOL_ASSET_INDEX, resolvePhoenixInstructionAddresses } from '@ellipsis-labs/rise';
import type { Authority } from '@ellipsis-labs/rise';
import type { DevnetReleaseTerms, PhoenixDevnetDestination } from '@market-reps/arena-contract';
import { devnetGenesis } from './privacy-rings.ts';

const rpc = createSolanaRpc('https://api.devnet.solana.com');
const { programAddress, globalConfigurationAddress } = resolvePhoenixInstructionAddresses({ phoenixEnv: 'beta' });
const expectedLoader = 'BPFLoaderUpgradeab1e11111111111111111111111';

export function readPhoenixSolCollateral(data: Uint8Array, wallet: string, trader: string) {
  const state = decodeTrader(data);
  if (state.authority !== wallet || state.key !== trader || state.traderPdaIndex !== 0 || state.traderSubaccountIndex !== 0) {
    throw new Error('Phoenix trader account does not match the reviewed collateral destination.');
  }
  return state.spotCollaterals.find(asset => asset.assetIndex === NATIVE_SOL_ASSET_INDEX)?.balance ?? 0n;
}

type OwnerGrant = { wallet: string; state: string; salt: string; frozen: DevnetReleaseTerms['frozen'] };
export async function checkPhoenixDevnet(review?: OwnerGrant): Promise<PhoenixDevnetDestination> {
  const configured = process.env.V0CAP_DEVNET_COLLATERAL_PROGRAM;
  const digest = process.env.V0CAP_DEVNET_COLLATERAL_SHA256;
  const program = configured && isAddress(configured) ? configured : undefined;
  const state = review && isAddress(review.state) ? review.state : undefined;
  const vault = program && state ? await collateralVault(program, state) : undefined;
  const trader = vault ? await deriveTraderAddresses(vault as Authority, 0, 0, programAddress).traderAccount() : undefined;
  const programData = program && vault ? (await getProgramDerivedAddress({
    programAddress: address(expectedLoader), seeds: [getAddressEncoder().encode(program)],
  }))[0] : undefined;
  const base = { cluster: 'devnet' as const, program: programAddress, configuration: globalConfigurationAddress, trader, vault };
  const options = { abortSignal: AbortSignal.timeout(5_000) };
  try {
    const [genesis, accounts] = await Promise.all([
      rpc.getGenesisHash().send(options),
      rpc.getMultipleAccounts([programAddress, globalConfigurationAddress, ...(trader && program && programData && state ? [trader, program, programData, state] : [])].map(address),
        { commitment: 'finalized', encoding: 'base64' }).send(options),
    ]);
    if (genesis !== devnetGenesis) return { ...base, status: 'unavailable', slot: null };
    const [venue, configuration, margin, executable, storage, grant] = accounts.value;
    const slot = Number(accounts.context.slot);
    if (!venue?.executable || venue.owner !== expectedLoader || !configuration || configuration.executable || configuration.owner !== programAddress) {
      return { ...base, status: 'absent', slot };
    }
    const config = decodeGlobalConfiguration(Buffer.from(configuration.data[0], 'base64'));
    if (!config.nativeSolSpotMetadata.isActive || (config.featureSet & GLOBAL_FEATURE_NATIVE_SOL_COLLATERALS) === 0) {
      return { ...base, status: 'collateral-disabled', slot };
    }
    const accounted = margin?.owner === programAddress && !margin.executable && trader && vault
      ? readPhoenixSolCollateral(Buffer.from(margin.data[0], 'base64'), vault, trader) : undefined;
    const result: PhoenixDevnetDestination = { ...base, status: 'verified', slot, accountedLamports: accounted?.toString() };
    if (!program || !programData || !state || !vault || !trader || !review || !digest || !/^[0-9a-f]{64}$/.test(digest) ||
        !executable?.executable || executable.owner !== expectedLoader || !storage || storage.executable || storage.owner !== expectedLoader ||
        !grant || grant.executable || grant.owner !== program) return result;
    const header = Buffer.from(executable.data[0], 'base64');
    const code = Buffer.from(storage.data[0], 'base64');
    if (header.length !== 36 || header.readUInt32LE() !== 2 || getAddressDecoder().decode(header.subarray(4)) !== programData ||
        code.length <= 45 || code.readUInt32LE() !== 3 || code[12] !== 0 || createHash('sha256').update(code.subarray(45)).digest('hex') !== digest) return result;
    const ready = verifyReadyGrant(Buffer.from(grant.data[0], 'base64'), accounts.context.slot, {
      owner: review.wallet, venue: programAddress, program, state, trader, salt: review.salt, cluster: 'devnet', frozen: review.frozen,
    });
    if (ready) result.guard = { ...ready, program, binarySha256: digest, state, vault, salt: review.salt };
    return result;
  } catch {
    return { ...base, status: 'unavailable', slot: null };
  }
}
