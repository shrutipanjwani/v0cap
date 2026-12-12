import { createHash } from 'node:crypto';
import type { OrderSide } from './strategy.ts';

export type QuoteLifecycleEvent =
  | { kind: 'intent'; at: number; clientOrderId: string; side: OrderSide; limitPriceQuoteLotsPerSol: string; requestedBaseLots: string }
  | { kind: 'paper-accepted'; at: number; clientOrderId: string; paperQuoteId: number; acceptedBaseLots: string }
  | { kind: 'paper-fill'; at: number; clientOrderId: string; signature: string; filledBaseLots: string }
  | { kind: 'paper-ended'; at: number; clientOrderId: string; reason: string };

export const makerLifecycleProtocol = 'v0cap-maker-order-lifecycle-v1';
export const makerLifecycleFile = 'quote-lifecycle.ndjson';
export const makerLifecycleReceipt = 'quote-lifecycle-receipt.json';
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
export const clientOrderId = (namespace: string, at: number, slot: number, side: OrderSide) =>
  String(BigInt('0x' + sha256(JSON.stringify([makerLifecycleProtocol, namespace, at, slot, side])).slice(0, 32)));

export function paperQuoteOutcomes(lifecycle: QuoteLifecycleEvent[]) {
  const orders = new Map<string, QuoteLifecycleEvent[]>();
  for (const event of lifecycle) {
    const events = orders.get(event.clientOrderId);
    if (events) events.push(event);
    else orders.set(event.clientOrderId, [event]);
  }
  return lifecycle.filter(event => event.kind === 'intent').map(intent => {
    const events = orders.get(intent.clientOrderId)!;
    const accepted = events.find(event => event.kind === 'paper-accepted');
    const finished = events.find(event => event.kind === 'paper-ended');
    const fills = events.filter(event => event.kind === 'paper-fill');
    const filled = fills.reduce((sum, event) => sum + BigInt(event.filledBaseLots), 0n);
    return { ...intent, acceptedBaseLots: accepted?.acceptedBaseLots ?? null, acknowledgedAt: accepted?.at ?? null,
      fills, filledBaseLots: String(filled), unfilledBaseLots: accepted ? String(BigInt(accepted.acceptedBaseLots) - filled) : null,
      endedAt: finished?.at ?? null, endedReason: finished?.reason ?? null };
  });
}
