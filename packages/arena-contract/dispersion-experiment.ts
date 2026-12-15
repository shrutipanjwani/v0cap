import type { LabDraft } from './strategy-lab.ts';

export const dispersionDemo = {
  market: 'SOL-PERP' as const, notionalUsd: 1000, limitsBps: [12, 5, 8, 10, 15, 20],
};
export type DispersionExperiment = typeof dispersionDemo;
export const dispersionPrompt = 'Buy SOL when it breaks its prior 15-minute high. Skip the entry if cross-venue price dispersion exceeds 12 bps. Run five variations so I can see whether changing that limit helps. Use $1,000 paper per strategy.';

export function dispersionVariants(limits: number[]) {
  return limits.map(limit => ({
    name: 'Dispersion ≤ ' + limit + ' bps',
    draft: { variantId: 'dispersion-' + String(limit).replace('.', '-'), kind: 'breakout', threshold: 0,
      lookbackMs: 900_000, conditions: [{metric:'cross_venue_price_dispersion_bps',operator:'lte',threshold:limit}] } satisfies LabDraft,
  }));
}
