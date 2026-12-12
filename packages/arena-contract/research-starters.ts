import { marketBase } from './strategy-lab.ts';
import type { ArenaMarket } from './strategy-lab.ts';
import type { ThesisVariant } from './strategy-lab.ts';
import { crossVenueBasisMetric } from './lab-metrics.ts';

const momentum: ThesisVariant = { name: 'Phoenix momentum', draft: { kind: 'momentum', threshold: 2 } };

export const researchStarters: { id: string; label: string; question: string; variants: ThesisVariant[] }[] = [
  {
    id: 'cross-venue-basis', label: 'Cross-venue basis', question: 'Does SOL momentum hold when perp venues disagree?',
    variants: [momentum, {
      name: 'Momentum + CoinGecko basis',
      draft: { kind: 'momentum', threshold: 2, variantId: 'coingecko-basis',
        conditions: [{ metric: crossVenueBasisMetric, operator: 'lte', threshold: 5 }] },
    }],
  },
  {
    id: 'range-breakout', label: 'Range breakout', question: 'Does clearing the prior 8-second high improve SOL entries?',
    variants: [momentum, { name: 'Range breakout', draft: { kind: 'breakout', threshold: 0.5 } }],
  },
  {
    id: 'taker-flow', label: 'Taker flow', question: 'Does aggressive buying improve SOL momentum entries?',
    variants: [momentum, { name: 'Momentum + taker flow', draft: { kind: 'momentum-flow', threshold: 60 } }],
  },
  {
    id: 'book-depth', label: 'Book depth', question: 'Does deeper bid liquidity confirm SOL momentum?',
    variants: [momentum, {
      name: 'Momentum + bid depth',
      draft: { kind: 'momentum', threshold: 2, variantId: 'bid-depth',
        conditions: [{ metric: 'bid_depth_share_pct', operator: 'gte', threshold: 65 }] },
    }],
  },
];

export function marketResearchStarters(market: ArenaMarket) {
  if (market === 'SOL-PERP') return researchStarters;
  return researchStarters.map(starter => ({ ...starter, question: starter.question.replace('SOL', marketBase(market)) }));
}
