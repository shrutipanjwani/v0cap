import type { ComparisonRequest, ComparisonResult, ExecutionReplayReport, Observation, OrderReview, OrderReviewRequest, OrderSimulation, OrderSimulationRequest, PerpForwardSummary, Setup, StrategyReplayReport } from '@market-reps/arena-contract';
import type { LabDraft, LabReport } from '@market-reps/arena-contract';

export type { Decision, MarketBar, Observation, Setup, Verdict } from '@market-reps/arena-contract';
export type Mode = 'replay' | 'live';

async function request<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...init });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error ?? 'v0cap.trade could not reach its API.');
  }
  return response.json();
}

export function getObservation(mode: Mode, signal?: AbortSignal) {
  return request<Observation>(mode === 'live' ? '/api/live' : '/replay.json', { signal });
}

export function getExecutionReplay(notional?: string, signal?: AbortSignal) {
  return request<ExecutionReplayReport>(executionReplayUrl(notional), { signal });
}

export function getStrategyExample(signal?: AbortSignal) {
  return request<StrategyReplayReport>('/api/strategy-example', { signal });
}

export function getPerpForwardExample(signal?: AbortSignal) {
  return request<PerpForwardSummary>('/api/perp-forward-example', { signal });
}

export function getLabExample(signal?: AbortSignal) {
  return request<LabReport>('/api/lab/example', { signal });
}

export function lockLabDrafts(drafts: LabDraft[]) {
  return request<{ id: string; commitment: string }>('/api/lab/lock', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ drafts }),
  });
}

export function replayLabDrafts(id: string) {
  return request<LabReport>('/api/lab/replay', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
}

export function executionReplayUrl(notional?: string) {
  return notional === undefined ? '/api/execution-replay' : `/api/execution-replay?${new URLSearchParams({ notional })}`;
}

export function runComparison(observationId: string, setup: Setup, signal?: AbortSignal) {
  return request<ComparisonResult>('/api/compare', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ observationId, setup } satisfies ComparisonRequest),
    signal,
  });
}

export function getOrderReview(input: OrderReviewRequest, signal?: AbortSignal) {
  return request<OrderReview>('/api/order-review', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal,
  });
}

export function simulateOrderReview(input: OrderSimulationRequest, signal?: AbortSignal) {
  return request<OrderSimulation>('/api/order-review/simulate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal,
  });
}
