import { freezeExecutable, loadExecutable } from './frozen-executable.ts';
import { document, sha256 } from '@market-reps/execution';
import { buildPhoenixStrategyGraph } from '@market-reps/execution/phoenix';
import { readRecordedReplayRules } from '@market-reps/execution/phoenix/tape';
import type { SolProgram, startSolProgram } from '@market-reps/execution/phoenix/sol-program';
import { parseLabDraft } from './lab-authoring.ts';

type Manifest = { schema: 'v0cap-sol-ioc-v1'; name: string; submissionSha256: string; executableSha256: string; program: SolProgram };

export async function freezeSolStrategy(submission: { name: string; rules_json: unknown }, directory: string) {
  const draft = parseLabDraft(submission.rules_json);
  if (typeof submission.name !== 'string' || !submission.name.trim() || draft.kind !== 'momentum' || draft.conditions?.length)
    throw new Error('This release supports one named SOL-PERP momentum rule without extra conditions.');
  const graph = buildPhoenixStrategyGraph([draft])!;
  const rules = await readRecordedReplayRules();
  return freezeExecutable(directory, 'sol-program', (executableSha256): Manifest => ({
    schema: 'v0cap-sol-ioc-v1', name: submission.name, submissionSha256: sha256(document(submission)), executableSha256,
    program: { market: 'SOL-PERP', graph, tickSize: rules.tickSize, baseLotsDecimals: rules.baseLotsDecimals,
      takerFee: rules.takerFee, holdMs: 10_000, capBps: 10, maxEntryQuoteLots: '5000000' }
  }));
}

export async function loadSolStrategy(directory: string, approvedDigest: string) {
  const { manifest, module: { startSolProgram: start } } = await loadExecutable<Manifest, { startSolProgram: typeof startSolProgram }>(
    directory, approvedDigest, 'v0cap-sol-ioc-v1');
  return { manifest, digest: approvedDigest, start: (session: string, at: number) => start(manifest.program, approvedDigest + '/' + session, at) };
}
