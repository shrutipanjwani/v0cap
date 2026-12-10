import { createPublicKey, verify } from 'node:crypto';
import { getBase58Encoder, isAddress } from '@solana/kit';
import type { DevnetReleaseTerms } from '@market-reps/arena-contract';

const ed25519DerPrefix = Buffer.from('302a300506032b6570032100', 'hex');

export function devnetReleaseMessage(terms: DevnetReleaseTerms) {
  return [
    'v0cap.trade | Solana devnet collateral review v1',
    'Approve these exact test funding terms. A separate transaction signature is required for settlement.',
    JSON.stringify(terms),
  ].join('\n');
}

export function verifyDevnetReleaseApproval(terms: DevnetReleaseTerms, signature: string) {
  if (Date.now() >= terms.expiresAt || !isAddress(terms.wallet) || !/^[A-Za-z0-9+/]{86}==$/.test(signature)) return false;
  const publicKey = createPublicKey({ key: Buffer.concat([ed25519DerPrefix, Buffer.from(getBase58Encoder().encode(terms.wallet))]), format: 'der', type: 'spki' });
  return verify(null, Buffer.from(devnetReleaseMessage(terms)), publicKey, Buffer.from(signature, 'base64'));
}
