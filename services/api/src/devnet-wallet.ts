import { createPublicKey, randomUUID, verify } from 'node:crypto';
import { getBase58Encoder, isAddress } from '@solana/kit';
import { devnetGenesis } from './privacy-rings.ts';

const ed25519DerPrefix = Buffer.from('302a300506032b6570032100', 'hex');

export type DevnetWalletChallenge = { thesisId: string; wallet: string; audience: string; nonce: string; expiresAt: number };

export function createDevnetWalletChallenge(thesisId: string, wallet: string, audience: string): DevnetWalletChallenge {
  return { thesisId, wallet, audience, nonce: randomUUID(), expiresAt: Date.now() + 120_000 };
}

export function devnetWalletMessage(challenge: DevnetWalletChallenge) {
  return [
    'v0cap.trade | Verify a Solana devnet wallet v1',
    'Authorize this workspace to read the devnet rehearsal receipt for this wallet.',
    JSON.stringify({ ...challenge, cluster: 'devnet', genesis: devnetGenesis }),
  ].join('\n');
}

export function verifyWalletMessage(wallet: string, message: string, signature: string) {
  if (!isAddress(wallet) || !/^[A-Za-z0-9+/]{86}==$/.test(signature)) return false;
  const key = createPublicKey({ key: Buffer.concat([ed25519DerPrefix, Buffer.from(getBase58Encoder().encode(wallet))]), format: 'der', type: 'spki' });
  return verify(null, Buffer.from(message), key, Buffer.from(signature, 'base64'));
}
