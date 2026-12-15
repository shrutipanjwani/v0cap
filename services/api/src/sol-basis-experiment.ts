import type {Thesis} from '@market-reps/arena-contract';

export const solBasisPreset = 'sol-bid-depth-basis-v1';
export const solBasisHoldMs = 120_000;
export function solBasisVariants():Thesis['variants'] {
  return [null,5,10,15,25,40].map(limit=>({
    name:limit===null?'SOL bid support · Phoenix control':'SOL bid support · CoinGecko ≤ '+limit+' bps',
    draft:{variantId:limit===null?'bid-control':'bid-basis-'+limit,kind:'imbalance',threshold:51,
      conditions:[{metric:'spread_bps',operator:'lte',threshold:3},
        ...(limit===null?[]:[{metric:'cross_venue_basis_range_bps' as const,operator:'lte' as const,threshold:limit}])]},
  }));
}

export const relativeBasisPreset = 'sol-relative-premium-v1';
export function relativeBasisVariants(): Thesis['variants'] {
  return [null, 0, 2, 4, 8, 12].map(minimum => ({
    name: minimum === null ? 'SOL bid support · Phoenix control' : 'SOL relative premium · ≥ ' + minimum + ' bps',
    draft: {
      variantId: minimum === null ? 'relative-control' : 'relative-' + minimum,
      kind: 'imbalance', threshold: 51,
      conditions: [{metric: 'spread_bps', operator: 'lte', threshold: 3},
        ...(minimum === null ? [] : [{metric: 'relative_perp_premium_bps' as const, operator: 'gte' as const, threshold: minimum}])],
    },
  }));
}
