import { createHash } from 'node:crypto';
import { labRulePayload } from '@market-reps/arena-contract';
import type { ArenaMarket, Thesis, ThesisTrial } from '@market-reps/arena-contract';
import { breakoutPair, pairTitles } from './sol-cohort-signals.ts';

export function freezeVariants(variants: Thesis['variants'], market: ArenaMarket): ThesisTrial['variants'] {
  return variants.map(({ name, draft, hypothesis, agent }) => {
    const rulePayload = JSON.stringify(labRulePayload(draft, market));
    return { name, draft, ...(agent && {agent}), ...(hypothesis && { hypothesis }), rulePayload, ruleFingerprint: createHash('sha256').update(rulePayload).digest('hex') };
  });
}

export function breakoutVariants(dispersionBps = 12) {
  return freezeVariants(breakoutPair.map((variantId, index) => ({
    name: pairTitles[index],
    draft: {
      variantId, kind: 'breakout', threshold: 0, lookbackMs: 900_000,
      ...(index === 1 && { conditions: [{ metric: 'cross_venue_price_dispersion_bps', operator: 'lte', threshold: dispersionBps }] }),
    },
  })), 'SOL-PERP');
}
