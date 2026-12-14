import { getAddressDecoder, getAddressEncoder, getProgramDerivedAddress, type Address } from '@solana/kit';

import { document, sha256 } from '@market-reps/execution';
import type { DevnetReleaseTerms } from '@market-reps/arena-contract';

export const releaseLamports = 4_000_000n;
type GrantReview = {
  cluster: 'devnet' | 'phoenix-litesvm'; salt: string; frozen: DevnetReleaseTerms['frozen'];
  owner: string; relay: string; program: string; state: string; venue: string; trader: string; expiry: string;
};

export function collateralCommitment(review: GrantReview) {
  return sha256(document({ ...review, protocol: 'v0cap-collateral-release-v1', amount: String(releaseLamports), returnWallet: review.owner }));
}

export function verifyReadyGrant(bytes: Buffer, slot: bigint, review: Omit<GrantReview, 'relay' | 'expiry'>) {
  if (bytes.length !== 145 || bytes[0] !== 1) return;
  const key = getAddressDecoder();
  const expiry = bytes.readBigUInt64LE(137);
  if (key.decode(bytes.subarray(1, 33)) !== review.owner || key.decode(bytes.subarray(97, 129)) !== review.venue ||
      bytes.readBigUInt64LE(129) !== releaseLamports || expiry <= slot) return;
  const relay = key.decode(bytes.subarray(33, 65));
  const commitment = collateralCommitment({ ...review, relay, expiry: String(expiry) });
  if (bytes.subarray(65, 97).toString('hex') !== commitment) return;
  return { relay, commitment, expirySlot: String(expiry) };
}

export async function collateralVault(program: Address, grant: Address) {
  const [vault] = await getProgramDerivedAddress({
    programAddress: program,
    seeds: ['collateral', getAddressEncoder().encode(grant)],
  });
  return vault;
}
