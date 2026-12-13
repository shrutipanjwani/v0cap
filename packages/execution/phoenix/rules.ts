import { readFile } from 'node:fs/promises';
import { readPhoenixPublic } from './public-read.ts';
import { isPhoenixSymbol } from './market.ts';
import type { PhoenixMakerRules } from './market.ts';

export type PhoenixReplayRules = PhoenixMakerRules & { source: string; capturedAt: number; takerFee: number };
export const phoenixRulesSnapshot = new URL('./sol-market.json', import.meta.url);

export type PhoenixInstrumentConfig = {
  symbol: string;
  marketStatus: string;
  tickSize: number;
  baseLotsDecimals: number;
  takerFee: number;
  fundingIntervalSeconds: number;
  metadata?: { name?: string; assetClass?: string | null; searchAliases?: string[]; coinGeckoId?: string | null } | null;
};

export function paperMarketBlocker(config: PhoenixInstrumentConfig) {
  if (config.marketStatus !== 'active') return 'Phoenix market status: ' + config.marketStatus + '. Aggressive paper entries are unavailable.';
  if (!Number.isInteger(config.baseLotsDecimals) || config.baseLotsDecimals < 0 || config.baseLotsDecimals > 6)
    return 'The simulator does not support this contract’s base-lot precision yet.';
  if (config.fundingIntervalSeconds !== 3600) return 'Funding reconciliation requires an hourly settlement interval.';
  if (!Number.isSafeInteger(config.tickSize) || config.tickSize <= 0 || !Number.isFinite(config.takerFee) || config.takerFee < 0 || config.takerFee >= 1)
    return 'Phoenix tick size or taker fee is unsupported.';
  return null;
}

export function crossVenueCoin(config: Pick<PhoenixInstrumentConfig, 'metadata'>) {
  const meta = config.metadata;
  return meta?.assetClass === 'crypto' && typeof meta.coinGeckoId === 'string' && meta.coinGeckoId.trim() ? meta.coinGeckoId : null;
}

export async function fetchPhoenixMarketRules(symbol: string, mode: 'maker' | 'directional' = 'directional'): Promise<PhoenixReplayRules> {
  if (!isPhoenixSymbol(symbol)) throw new Error('Choose a Phoenix market symbol.');
  const source = 'https://perp-api.phoenix.trade/v1/view/exchange/market/' + encodeURIComponent(symbol);
  const { response } = await readPhoenixPublic(source, 10_000, 30_000);
  if (!response.ok) throw new Error('Phoenix market rules returned HTTP ' + response.status + '.');
  const rules = { ...await response.json(), source, capturedAt: Date.now() };
  if (rules.symbol !== symbol) {
    throw new Error('Phoenix did not return an active or post-only configuration for ' + symbol + '.');
  }
  const blocker = mode === 'maker' && rules.marketStatus === 'postOnly' ? null : paperMarketBlocker(rules);
  if (blocker) throw new Error(blocker);
  validatePhoenixReplayRules(rules);
  return rules;
}

export async function readRecordedReplayRules(path: string | URL = phoenixRulesSnapshot): Promise<PhoenixReplayRules> {
  const rules = JSON.parse(await readFile(path, 'utf8')) as PhoenixReplayRules;
  validatePhoenixReplayRules(rules);
  return rules;
}

export function validatePhoenixReplayRules(rules: PhoenixReplayRules) {
  if (!rules || !Number.isSafeInteger(rules.capturedAt) || rules.capturedAt <= 0 || typeof rules.source !== 'string' || !rules.source ||
      !Number.isSafeInteger(rules.tickSize) || rules.tickSize <= 0 || !Number.isSafeInteger(rules.baseLotsDecimals) ||
      rules.baseLotsDecimals < 0 || rules.baseLotsDecimals > 6 || !Number.isFinite(rules.takerFee) || rules.takerFee < 0 || rules.takerFee >= 1) {
    throw new Error('Saved Phoenix rules have unsupported precision or fees.');
  }
}
