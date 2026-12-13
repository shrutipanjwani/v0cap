import { address } from '@solana/kit';
import { document, sha256 } from '@market-reps/execution';
import { validatePhoenixReplayRules } from '@market-reps/execution/phoenix/tape';
import type { MakerTerms, MakerDecisionFn, PaperStreamLock } from '@market-reps/execution/phoenix';
import { freezeExecutable, loadExecutable } from './frozen-executable.ts';

type Manifest = { schema: 'v0cap-phoenix-maker-v1'; executableSha256: string; terms: MakerTerms };

function marketTerms(lock: PaperStreamLock): MakerTerms {
  const { symbol, tickSize, baseLotsDecimals } = lock.rules;
  validatePhoenixReplayRules(lock.rules);
  if (!('marketPubkey' in lock.rules) || typeof lock.rules.marketPubkey !== 'string' ||
      !Number.isFinite(lock.budget.quoteUsd) || lock.budget.quoteUsd <= 0 ||
      !Number.isFinite(lock.budget.inventoryUsd) || lock.budget.inventoryUsd <= 0)
    throw new Error('Missing maker market identity or risk limits.');
  return { symbol, tickSize, baseLotsDecimals, marketPubkey: address(lock.rules.marketPubkey), ...lock.budget };
}

export function freezeMaker(directory: string, lock: PaperStreamLock) {
  const terms = marketTerms(lock);
  return freezeExecutable(directory, 'maker-program', (executableSha256): Manifest => ({
    schema: 'v0cap-phoenix-maker-v1', executableSha256, terms,
  }));
}

export async function loadMaker(directory: string, digest: string, lock: PaperStreamLock) {
  const { manifest, module } = await loadExecutable<Manifest, { startMakerProgram: (terms: MakerTerms, id: string) => MakerDecisionFn }>(
    directory, digest, 'v0cap-phoenix-maker-v1');
  if (document(manifest.terms) !== document(marketTerms(lock))) throw new Error('Market or risk limits differ from the frozen maker.');
  return { manifest, decide: module.startMakerProgram(manifest.terms, sha256(document(lock))) };
}
