export const makerPolicy = {
  version: 'phoenix-sol-maker-shadow-v1', bookMaxAgeMs: 1_000, feedMaxIdleMs: 5_000,
  orderLatencyMs: 250, refreshMs: 2_500, expireMs: 12_000,
  quoteBaseLots: '100', maxInventoryBaseLots: '300', halfSpreadTicks: '1', maxInventorySkewTicks: '2',
} as const;

export const pilotLimits = { quoteBaseLots: '5', maxInventoryBaseLots: '5', maxQuoteNotionalUsdc: '10',
  maxNetworkFeeLamports: '10000', orderLifetimeSlots: 90, maxApprovalMs: 28_000, observationMs: 150_000 } as const;

export const paperPilotPolicy = { ...makerPolicy, version: 'phoenix-sol-maker-paper-pilot-v1',
  quoteBaseLots: pilotLimits.quoteBaseLots, maxInventoryBaseLots: pilotLimits.maxInventoryBaseLots,
  maxQuoteNotionalUsdc: pilotLimits.maxQuoteNotionalUsdc, orderLifetimeSlots: pilotLimits.orderLifetimeSlots } as const;
