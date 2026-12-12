import { readFile } from 'node:fs/promises';
import { isPhoenixSymbol } from './market.ts';
import type { PhoenixMakerRules } from './market.ts';

export type PhoenixReplayRules = PhoenixMakerRules & { source: string; capturedAt: number; takerFee: number };
export const phoenixRulesSnapshot = new URL('./sol-market.json', import.meta.url);

export async function fetchPhoenixMarketRules(symbol: string): Promise<PhoenixReplayRules> {
  if (!isPhoenixSymbol(symbol)) throw new Error('Choose a Phoenix market symbol.');
  const source = 'https://perp-api.phoenix.trade/v1/view/exchange/market/' + encodeURIComponent(symbol);
  const response = await fetch(source, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error('Phoenix market rules returned HTTP ' + response.status + '.');
  const rules = { ...await response.json(), source, capturedAt: Date.now() };
  if (rules.symbol !== symbol || !['active', 'postOnly'].includes(rules.marketStatus)) {
    throw new Error('Phoenix did not return an active or post-only configuration for ' + symbol + '.');
  }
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
