import type { OrderReview, OrderReviewRequest, OrderSimulation, OrderSimulationRequest } from '@market-reps/arena-contract';

export async function requestArena<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...init });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const message = typeof body?.error === 'string' ? body.error
      : response.status >= 500 ? 'The Arena API is unavailable. Try again shortly.' : 'Arena could not complete this request.';
    throw Object.assign(new Error(message), { status: response.status, retryAt: body?.retryAt });
  }
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Arena returned an unexpected response.');
  return response.json();
}

export function getOrderReview(input: OrderReviewRequest, signal?: AbortSignal) {
  return requestArena<OrderReview>('/api/order-review', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal,
  });
}

export function simulateOrderReview(input: OrderSimulationRequest, signal?: AbortSignal) {
  return requestArena<OrderSimulation>('/api/order-review/simulate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal,
  });
}
