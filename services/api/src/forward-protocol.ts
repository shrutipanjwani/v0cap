import { createHash } from 'node:crypto';
import type { PerpStrategySpec, StrategySpec } from '@market-reps/arena-contract';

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
