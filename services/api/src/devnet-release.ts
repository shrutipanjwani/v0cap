import type { DevnetReleaseTerms } from '@market-reps/arena-contract';
import { verifyWalletMessage } from './devnet-wallet.ts';

export function devnetReleaseMessage(terms: DevnetReleaseTerms) {
  return [
    'v0cap.trade | Solana devnet collateral review v3',
    'Approve these exact test funding terms. A separate transaction signature is required for settlement.',
    JSON.stringify(terms),
  ].join('\n');
}

export function verifyDevnetReleaseApproval(terms: DevnetReleaseTerms, signature: string) {
  return Date.now() < terms.expiresAt && verifyWalletMessage(terms.wallet, devnetReleaseMessage(terms), signature);
}
