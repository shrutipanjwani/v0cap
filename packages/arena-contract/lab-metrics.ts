export const labMetricCatalogVersion = 'phoenix-sol-perp-metrics-v3';
export const crossVenueBasisMetric = 'cross_venue_basis_range_bps';

export const labMetrics = {
  mid_return_bps: { name: 'Midpoint return', unit: 'bps', source: 'Phoenix book', lookbacksMs: [4_000, 8_000, 20_000],
    defaultLookbackMs: 4_000, minimum: -5_000, maximum: 5_000,
    meaning: 'Midpoint change between the latest two-sided book and a fresh book at the requested lookback.' },
  spread_bps: { name: 'Bid-ask spread', unit: 'bps', source: 'Phoenix book', lookbacksMs: [],
    defaultLookbackMs: null, minimum: 0, maximum: 5_000, meaning: 'Best ask minus best bid, divided by the midpoint.' },
  bid_depth_share_pct: { name: 'Bid share of top-five depth', unit: '%', source: 'Phoenix book', lookbacksMs: [],
    defaultLookbackMs: null, minimum: 0, maximum: 100, meaning: 'Bids as a percentage of visible size across the five nearest levels on each side.' },
  entry_depth_to_target_pct: { name: 'Buyable depth at your size', unit: '%', source: 'Phoenix book', lookbacksMs: [],
    defaultLookbackMs: null, minimum: 0, maximum: 100_000,
    meaning: 'Displayed ask notional inside the frozen entry price cap as a percentage of the thesis order target at signal time.' },
  taker_buy_share_pct: { name: 'Taker buy share', unit: '%', source: 'Phoenix fills', lookbacksMs: [5_000, 10_000, 20_000],
    defaultLookbackMs: 20_000, minimum: 0, maximum: 100, meaning: 'Buy-side share of observed voluntary perp taker quote volume. Unavailable with no observed volume or incomplete coverage.' },
  taker_volume_usd: { name: 'Taker volume', unit: 'USD', source: 'Phoenix fills', lookbacksMs: [5_000, 10_000, 20_000],
    defaultLookbackMs: 20_000, minimum: 0, maximum: 1_000_000_000, meaning: 'Observed voluntary buy and sell taker quote volume in the lookback.' },
  realized_volatility_bps: { name: 'Realized midpoint volatility', unit: 'bps', source: 'Phoenix book', lookbacksMs: [10_000, 20_000],
    defaultLookbackMs: 20_000, minimum: 0, maximum: 5_000,
    meaning: 'Square root of summed squared one-second midpoint log returns in the window, in bps without annualization. Every sample needs a fresh two-sided book.' },
  mark_to_index_basis_bps: { name: 'Mark-to-index basis', unit: 'bps', source: 'Phoenix marketStatsV2', lookbacksMs: [],
    defaultLookbackMs: null, minimum: -5_000, maximum: 5_000,
    meaning: 'Phoenix mark divided by its oracle index minus one, in bps. Both prices come from one fresh Phoenix market-stats frame.' },
  relative_perp_premium_bps: { name: 'Phoenix discount to cross-venue perp premium', unit: 'bps', source: 'CoinGecko contract and index prices, Phoenix mark and oracle', lookbacksMs: [],
    defaultLookbackMs: null, minimum: -10_000, maximum: 10_000,
    meaning: 'Median external contract-to-index premium minus the current Phoenix mark-to-index premium. At least three venues with trades within 15 minutes.' },
  phoenix_discount_to_venue_median_bps: { name: 'Phoenix discount to venue median', unit: 'bps', source: 'CoinGecko derivatives snapshot and Phoenix book', lookbacksMs: [],
    defaultLookbackMs: null, minimum: -10_000, maximum: 10_000,
    meaning: 'Fresh eight-venue median price minus the Phoenix midpoint, divided by the median. All eight trades and the snapshot must be at most 60 seconds old.' },
  cross_venue_price_dispersion_bps: { name: 'Eight-venue price dispersion', unit: 'bps', source: 'CoinGecko derivatives snapshot', lookbacksMs: [],
    defaultLookbackMs: null, minimum: 0, maximum: 10_000,
    meaning: 'Range of eight fresh contract prices divided by the median price, in basis points.' },
  [crossVenueBasisMetric]: { name: 'Cross-venue basis range', unit: 'bps', source: 'CoinGecko derivatives snapshot', lookbacksMs: [],
    defaultLookbackMs: null, minimum: 0, maximum: 5_000,
    meaning: 'Highest minus lowest CoinGecko perp basis for the selected market, in bps, across at least three venues. Snapshot and ticker activity must be within 15 minutes.' },
} as const;

export type LabMetricId = keyof typeof labMetrics;
export type LabMetricQuery = { metric: LabMetricId; lookbackMs?: number };
export type LabCondition = LabMetricQuery & { operator: 'gte' | 'lte'; threshold: number };
