import { address, createSolanaRpc } from '@solana/kit';
import { decodeGlobalConfiguration, decodeTrader, deriveTraderAddresses, GLOBAL_FEATURE_NATIVE_SOL_COLLATERALS, NATIVE_SOL_ASSET_INDEX, resolvePhoenixInstructionAddresses } from '@ellipsis-labs/rise';
import type { Authority } from '@ellipsis-labs/rise';
import type { PhoenixDevnetDestination } from '@market-reps/arena-contract';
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

export async function checkPhoenixDevnet(wallet?: string): Promise<PhoenixDevnetDestination> {
  const trader = wallet ? await deriveTraderAddresses(wallet as Authority, 0, 0, programAddress).traderAccount() : undefined;
  const base = { cluster: 'devnet' as const, program: programAddress, configuration: globalConfigurationAddress, trader };
  const options = { abortSignal: AbortSignal.timeout(5_000) };
  try {
    const [genesis, accounts] = await Promise.all([
      rpc.getGenesisHash().send(options),
      rpc.getMultipleAccounts([programAddress, globalConfigurationAddress, ...(trader ? [trader] : [])].map(address),
        { commitment: 'finalized', encoding: 'base64' }).send(options),
    ]);
    if (genesis !== devnetGenesis) return { ...base, status: 'unavailable', slot: null };
    const [program, configuration, margin] = accounts.value;
    const slot = Number(accounts.context.slot);
    if (!program?.executable || program.owner !== expectedLoader || !configuration || configuration.executable || configuration.owner !== programAddress) {
      return { ...base, status: 'absent', slot };
    }
    const config = decodeGlobalConfiguration(Buffer.from(configuration.data[0], 'base64'));
    if (!config.nativeSolSpotMetadata.isActive || (config.featureSet & GLOBAL_FEATURE_NATIVE_SOL_COLLATERALS) === 0) {
      return { ...base, status: 'collateral-disabled', slot };
    }
    const accounted = margin?.owner === programAddress && !margin.executable && trader && wallet
      ? readPhoenixSolCollateral(Buffer.from(margin.data[0], 'base64'), wallet, trader) : undefined;
    return { ...base, status: 'verified', slot, accountedLamports: accounted?.toString() };
  } catch {
    return { ...base, status: 'unavailable', slot: null };
  }
}
