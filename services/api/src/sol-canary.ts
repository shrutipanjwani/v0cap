import { buildCreatePermissionIx, buildSetPermissionIx, decodePermission, getPhoenixPermissionAddress,
  POSITION_AUTHORITY_PERMISSION } from '@ellipsis-labs/rise';
import { getCreateAccountInstruction } from '@solana-program/system';
import { AccountRole, address, getAddressEncoder, getProgramDerivedAddress, type AccountMeta,
  type Address, type TransactionSigner } from '@solana/kit';

const hawkeye = address('RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj');
const phoenix = address('EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih');

export async function solCanaryAuthority(program: Address, state: Address, owner: Address) {
  const [authority] = await getProgramDerivedAddress({ programAddress: program,
    seeds: ['v0cap-canary', getAddressEncoder().encode(state)] });
  const permission = await getPhoenixPermissionAddress(owner, authority);
  return { program, state, authority, permission };
}

export type Scope = Awaited<ReturnType<typeof solCanaryAuthority>>;

export function checkCanaryGrant(scope: Scope, owner: Address, relay: Address, digest: string,
  venue: readonly AccountMeta[], policyData: Uint8Array, permissionData: Uint8Array, phases: readonly number[] = [1]) {
  const data = Buffer.from(policyData);
  const permission = decodePermission(permissionData);
  if (data.length !== 98 + 32 * venue.length || !phases.includes(data[0]) ||
      !data.subarray(2, 34).equals(Buffer.from(getAddressEncoder().encode(relay))) || data.subarray(34, 66).toString('hex') !== digest ||
      !venue.every((a, i) => data.subarray(98 + i * 32, 130 + i * 32).equals(Buffer.from(getAddressEncoder().encode(a.address)))) ||
      permission.permissionAuthority !== owner || permission.delegatedKey !== scope.authority ||
      permission.permission !== POSITION_AUTHORITY_PERMISSION || permission.allowedSignerActions !== 2n) {
    throw new Error('Phoenix permission or policy state differs from the reviewed canary scope.');
  }
}

export function checkNewCanaryGrant(scope: Scope, owner: Address, relay: Address, digest: string,
  venue: readonly AccountMeta[], policyData: Uint8Array, permissionData: Uint8Array) {
  checkCanaryGrant(scope, owner, relay, digest, venue, policyData, permissionData);
}

export function solCanaryMarketAccounts(scope: Scope, input: {
  logAuthorityAddress: string; globalConfigurationAddress: string; traderAccount: string; perpAssetMap: string;
  globalTraderIndex: readonly string[]; activeTraderBuffer: readonly string[]; orderbook: string; splineCollection: string;
}): AccountMeta[] {
  if (!input.globalTraderIndex.length || !input.activeTraderBuffer.length) throw new Error('Phoenix market accounts are incomplete.');
  const keys = [phoenix, input.logAuthorityAddress, input.globalConfigurationAddress, scope.authority, scope.permission,
    input.traderAccount, input.perpAssetMap, ...input.globalTraderIndex, ...input.activeTraderBuffer, input.orderbook, input.splineCollection];
  return keys.map((key, i) => ({ address: address(key), role: i === 3 ? AccountRole.READONLY_SIGNER :
    i < 2 ? AccountRole.READONLY : AccountRole.WRITABLE }));
}

function scopeAccounts(scope: Scope, actor: Address, venue: readonly AccountMeta[], initializing: boolean) {
  if (venue.length < 11 || venue.length > 32 || venue[0].address !== phoenix ||
      venue[3].address !== scope.authority || venue[4].address !== scope.permission) {
    throw new Error('Phoenix accounts disagree with the scoped grant.');
  }
  return [{ address: actor, role: AccountRole.READONLY_SIGNER },
    { address: scope.state, role: initializing ? AccountRole.WRITABLE_SIGNER : AccountRole.WRITABLE },
    { address: hawkeye, role: AccountRole.READONLY },
    ...venue.map((meta, index) => index === 3 ? { address: meta.address, role: AccountRole.READONLY } : meta)];
}

export function solCanaryApproval(scope: Scope, venue: readonly AccountMeta[], terms: {
  owner: TransactionSigner; state: TransactionSigner; relay: Address; digest: string;
  maxEntryTicks: bigint; minExitTicks: bigint; entryDeadline: bigint; rentLamports: bigint;
}) {
  if (terms.state.address !== scope.state || !/^[a-f0-9]{64}$/.test(terms.digest) ||
      terms.maxEntryTicks <= 0n || terms.maxEntryTicks > 50000n ||
      terms.minExitTicks <= 0n || terms.minExitTicks > terms.maxEntryTicks) throw new Error('Invalid SOL canary scope.');
  const data = Buffer.alloc(89);
  data.set(getAddressEncoder().encode(terms.relay), 1);
  data.set(Buffer.from(terms.digest, 'hex'), 33);
  data.writeBigUInt64LE(terms.maxEntryTicks, 65);
  data.writeBigUInt64LE(terms.minExitTicks, 73);
  data.writeBigUInt64LE(terms.entryDeadline, 81);
  const grant = { permissionAuthority: terms.owner.address, delegatedKey: scope.authority,
    permissionPda: scope.permission };
  return [
    getCreateAccountInstruction({ payer: terms.owner, newAccount: terms.state, space: 98 + 32 * venue.length,
      lamports: terms.rentLamports, programAddress: scope.program }),
    { programAddress: scope.program, accounts: scopeAccounts(scope, terms.owner.address, venue, true), data },
    buildCreatePermissionIx({ ...grant, payer: terms.owner.address }),
    buildSetPermissionIx({ ...grant, permission: POSITION_AUTHORITY_PERMISSION, allowedSignerActions: 2n,
      expiresAtTimestamp: null }),
  ];
}

export function solCanaryOrder(scope: Scope, relay: Address, venue: readonly AccountMeta[],
  leg: 'entry' | 'exit', priceTicks: bigint, lastValidSlot: bigint, clientOrderId: bigint) {
  if (clientOrderId < 0n || clientOrderId >= 1n << 128n) throw new Error('Invalid Phoenix client order ID.');
  const data = Buffer.alloc(33);
  data[0] = leg === 'entry' ? 1 : 2;
  data.writeBigUInt64LE(priceTicks, 1);
  data.writeBigUInt64LE(lastValidSlot, 9);
  data.writeBigUInt64LE(clientOrderId & 0xffffffffffffffffn, 17);
  data.writeBigUInt64LE(clientOrderId >> 64n, 25);
  return { programAddress: scope.program, accounts: scopeAccounts(scope, relay, venue, false), data };
}
