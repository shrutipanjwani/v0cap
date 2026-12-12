export const makerPolicy = {
  version: 'phoenix-sol-maker-shadow-v1', bookMaxAgeMs: 1_000, feedMaxIdleMs: 5_000,
  orderLatencyMs: 250, refreshMs: 2_500, expireMs: 12_000,
  quoteBaseLots: '100', maxInventoryBaseLots: '300', halfSpreadTicks: '1', maxInventorySkewTicks: '2',
} as const;

export const pilotLimits = { quoteBaseLots: '1', maxInventoryBaseLots: '1', maxQuoteNotionalUsdc: '10',
  maxNetworkFeeLamports: '10000', orderLifetimeSlots: 90, maxApprovalMs: 28_000, observationMs: 150_000 } as const;

export const legacyPaperPilotPolicy = { ...makerPolicy, version: 'phoenix-sol-maker-paper-pilot-v1',
  quoteBaseLots: '5', maxInventoryBaseLots: '5',
  maxQuoteNotionalUsdc: pilotLimits.maxQuoteNotionalUsdc, orderLifetimeSlots: pilotLimits.orderLifetimeSlots } as const;

export const paperPilotPolicy = { ...legacyPaperPilotPolicy, version: 'phoenix-sol-maker-paper-pilot-v2',
  quoteBaseLots: pilotLimits.quoteBaseLots, maxInventoryBaseLots: pilotLimits.maxInventoryBaseLots } as const;

export const marketPaperPilotPolicy = { ...paperPilotPolicy, version: 'phoenix-market-maker-paper-v1' } as const;
