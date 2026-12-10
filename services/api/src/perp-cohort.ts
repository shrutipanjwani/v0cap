import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PerpCohortCandidate, PerpCohortReport, PerpFlowEvidence, PerpForwardReport } from '@market-reps/arena-contract';

export function parsePerpCohort(input: unknown): PerpCohortCandidate[] {
  if (!Array.isArray(input) || input.length < 2 || input.length > 10) throw new Error('A cohort needs two to ten strategy drafts.');
  const names = new Set<string>();
  const rules = new Set<string>();
  return input.map((value: PerpCohortCandidate) => {
    if (value === null || typeof value !== 'object' || Object.keys(value).length !== 2) {
      throw new Error('A draft may contain only its name and confirmation rule.');
    }
    const name = typeof value?.name === 'string' ? value.name.trim() : '';
    if (!name || name.length > 48 || names.has(name.toLowerCase())) throw new Error('Give each strategy a unique name of at most 48 characters.');
    const draft = value.confirmation;
    let confirmation: PerpCohortCandidate['confirmation'];
    if (draft?.kind === 'momentum' && Object.keys(draft).length === 1) confirmation = { kind: 'momentum' };
    else if (draft?.kind === 'perp-flow' && Object.keys(draft).length === 3 && Number.isFinite(draft.minUsd) && draft.minUsd > 0 &&
        Number.isFinite(draft.minBuyShare) && draft.minBuyShare >= 0.5 && draft.minBuyShare <= 1) {
      confirmation = { kind: 'perp-flow', minUsd: draft.minUsd, minBuyShare: draft.minBuyShare };
    } else throw new Error('Use momentum or perp-flow confirmation with a positive minimum volume and a buy share between 0.5 and 1.');
    const fingerprint = JSON.stringify(confirmation);
    if (rules.has(fingerprint)) throw new Error('Each strategy needs a distinct rule.');
    names.add(name.toLowerCase());
    rules.add(fingerprint);
    return { name, confirmation };
  });
}

export function createPerpCohortLock(candidates: PerpCohortCandidate[], parentCommitment: string, lockedAt: number) {
  const rules = { protocol: 'cohort-sol-perp-v1', parentCommitment, candidates } as const;
  return { ...rules, commitment: createHash('sha256').update(JSON.stringify(rules)).digest('hex'), lockedAt };
}

export function perpFlowGate(flow: PerpFlowEvidence, minUsd: number, minBuyShare: number) {
  if (flow.status !== 'usable') return { result: 'waiting', reason: 'A current Phoenix fill page did not cover the signal window.' } as const;
  if ((flow.volumeUsd ?? 0) < minUsd || (flow.buyShare ?? 0) < minBuyShare) {
    return { result: 'filtered', reason: 'Phoenix taker buying fell below the locked volume or buy-share rule.' } as const;
  }
}

export async function evaluatePerpCohort(folder: string, pair: PerpForwardReport): Promise<PerpCohortReport> {
  const [raw, parentRaw] = await Promise.all([readFile(join(folder, 'cohort-lock.json'), 'utf8'), readFile(join(folder, 'trial-lock.json'), 'utf8')]);
  const archived = JSON.parse(raw) as ReturnType<typeof createPerpCohortLock>;
  const parent = JSON.parse(parentRaw) as { lockedAt: number };
  const candidates = parsePerpCohort(archived?.candidates);
  const lock = createPerpCohortLock(candidates, pair.ruleCommitment, parent.lockedAt);
  if (!pair.lockedBeforeCapture || archived.protocol !== lock.protocol || archived.parentCommitment !== pair.ruleCommitment ||
      archived.lockedAt !== parent.lockedAt || archived.commitment !== lock.commitment) throw new Error('The cohort does not match the pre-capture lock.');

  const trials: PerpCohortReport['trials'] = pair.trials.flatMap(({ startAt, endAt, opportunity, runs }) => {
    if (!opportunity) return [];
    const baseline = runs.find(run => run.variant === 'momentum');
    if (!baseline) throw new Error('Momentum execution evidence is missing from the paired tape.');
    const results = candidates.map(({ name, confirmation }) => {
      const gate = confirmation.kind === 'perp-flow' ? perpFlowGate(opportunity.flow, confirmation.minUsd, confirmation.minBuyShare) : undefined;
      return gate ? { name, ...gate, netPnlUsd: null } : { name, result: baseline.result, netPnlUsd: baseline.netPnlUsd, reason: baseline.reason };
    });
    return [{ startAt, endAt, comparable: results.every(run => run.result === 'closed' || run.result === 'filtered'), results }];
  });
  const common = trials.filter(trial => trial.comparable);
  const standings = candidates.map((candidate, index) => {
    const runs = common.map(trial => trial.results[index]);
    return { candidate, netPnlUsd: runs.length ? Number(runs.reduce((pnl, run) => pnl + (run.netPnlUsd ?? 0), 0).toFixed(6)) : null,
      closedTrades: runs.filter(run => run.result === 'closed').length, stayedFlat: runs.filter(run => run.result === 'filtered').length };
  }).sort((a, b) => (b.netPnlUsd ?? 0) - (a.netPnlUsd ?? 0));
  return { protocol: lock.protocol, cohortCommitment: lock.commitment, comparableTrials: common.length, triggeredTrials: trials.length,
    standings, qualification: 'insufficient-evidence', trials };
}
