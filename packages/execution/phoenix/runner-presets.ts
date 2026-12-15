import type { RunnerSpec } from './paper-runners.ts';
export const runnerPresets = {
  grid: {kind:'grid', levelsPerSide:3, spacingTicks:2, lots:10, maxInventoryLots:30},
  ema: {kind:'ta', barMs:1000, lots:10, capBps:8, rule:{indicator:'ema-cross',fast:3,slow:7}},
  rsi: {kind:'ta', barMs:1000, lots:10, capBps:8, rule:{indicator:'rsi-cross',period:5,enterAbove:30,exitAbove:70}},
} as const satisfies Record<string,RunnerSpec>;
