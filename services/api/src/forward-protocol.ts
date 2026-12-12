import { createHash } from 'node:crypto';
import type { PerpStrategySpec, StrategySpec, ThesisTrial } from '@market-reps/arena-contract';

export const exitTailMs = (spec: Pick<PerpStrategySpec, 'holdMs' | 'latencyMs'>) => spec.holdMs + 2 * spec.latencyMs;

export function forwardRoundCommitment({ execution, variants, id, lockedAt, endsAt, exitCoverage }: ThesisTrial) {
  const lock = { protocol: exitCoverage ? 'v0cap-forward-v3' : 'v0cap-forward-v2', execution, variants, id, lockedAt, endsAt,
    ...(exitCoverage && { exitCoverage }) };
  return createHash('sha256').update(JSON.stringify(lock)).digest('hex');
}

export function createForwardLock(spec: StrategySpec, lockedAt: number) {
  const windowMs = Math.max(30_000, spec.holdMs + 2 * spec.latencyMs + 1_000);
  const rules = { protocol: 'paired-sol-forward-v1', windowMs, spec } as const;
  const commitment = createHash('sha256').update(JSON.stringify(rules)).digest('hex');
  return { ...rules, commitment, lockedAt };
}

export function createPerpForwardLock(spec: PerpStrategySpec, lockedAt: number) {
  const windowMs = Math.max(30_000, spec.holdMs + 2 * spec.latencyMs + 1_000);
  const rules = { protocol: 'paired-sol-perp-v1', windowMs, bookMaxAgeMs: 1_000, spec } as const;
  const commitment = createHash('sha256').update(JSON.stringify(rules)).digest('hex');
  return { ...rules, commitment, lockedAt };
}
