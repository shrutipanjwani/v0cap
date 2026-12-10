import type { PrivacyRingsStatus } from '@market-reps/arena-contract';

export const devnetGenesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
export const privacyProgram = 'ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW';
const registry = 'regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ';
export const stateTree = '777pvSGe5LaBd9nCczvE2FXEauiwtfGJ5XRpjKyniGor';
export const solInterface = 'CiNmas621VuyofiDSrEPfTXHKrdZuB6jMKECyNiMpLXE';
const programLoader = 'BPFLoaderUpgradeab1e11111111111111111111111';
const systemProgram = '11111111111111111111111111111111';

type Account = { executable: boolean; owner: string } | null;
type AccountResult = { context: { slot: number }; value: Account[] };

async function read<T>(method: string, params: unknown[]) {
  const response = await fetch('https://api.devnet.solana.com', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(5_000),
    body: JSON.stringify({ jsonrpc: '2.0', id: method, method, params }),
  });
  if (!response.ok) throw new Error('Solana devnet RPC unavailable');
  const envelope = await response.json() as { result?: T; error?: unknown };
  if (envelope.error || envelope.result === undefined) throw new Error('Solana devnet rejected the read');
  return envelope.result;
}

export function createPrivacyRingsProbe() {
  let cached: PrivacyRingsStatus | undefined;
  let inFlight: Promise<PrivacyRingsStatus> | undefined;

  async function verify(): Promise<PrivacyRingsStatus> {
    const program = privacyProgram;
    const base = { cluster: 'devnet' as const, program, registry, stateTree, solInterface };
    try {
      const [actualGenesis, accounts] = await Promise.all([
        read<string>('getGenesisHash', []),
        read<AccountResult>('getMultipleAccounts', [[program, registry, stateTree, solInterface],
          { commitment: 'finalized', encoding: 'base64', dataSlice: { offset: 0, length: 0 } }]),
      ]);
      const { slot } = accounts.context;
      const [poolProgram, registryProgram, tree, nativeSol] = accounts.value;
      const valid = actualGenesis === devnetGenesis && Number.isSafeInteger(slot) && slot > 0
        && accounts.value.length === 4 && poolProgram?.executable === true && poolProgram.owner === programLoader
        && registryProgram?.executable === true && registryProgram.owner === programLoader
        && tree?.executable === false && tree.owner === program && nativeSol?.executable === false && nativeSol.owner === systemProgram;
      return { ...base, checkedAt: Date.now(), status: valid ? 'verified' : 'mismatch', slot: valid ? slot : null };
    } catch {
      return { ...base, checkedAt: Date.now(), status: 'unavailable', slot: null };
    }
  }

  return function status() {
    if (cached && Date.now() - cached.checkedAt < (cached.status === 'verified' ? 60_000 : 5_000)) return Promise.resolve(cached);
    return inFlight ??= verify().then(result => { cached = result; return result; }).finally(() => { inFlight = undefined; });
  };
}
