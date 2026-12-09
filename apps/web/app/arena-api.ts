import type { ComparisonRequest, Decision, Observation, Setup } from '@market-reps/arena-contract';

export type { Decision, MarketBar, Observation, Setup, Verdict } from '@market-reps/arena-contract';
export type Mode = 'replay' | 'live';

async function request<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...init });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error ?? 'Market Reps could not reach its API.');
  }
  return response.json();
}

export function getObservation(mode: Mode, signal?: AbortSignal) {
  return request<Observation>(mode === 'live' ? '/api/live' : '/replay.json', { signal });
}

export function runComparison(observationId: string, setup: Setup, signal?: AbortSignal) {
  return request<Decision>('/api/compare', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ observationId, setup } satisfies ComparisonRequest),
    signal,
  });
}
