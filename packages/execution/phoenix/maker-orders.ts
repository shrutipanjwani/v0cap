import { clientOrderId } from '../order-evidence.ts';
import type { QuoteLifecycleEvent } from '../order-evidence.ts';
import type { OrderJournal } from '../order-journal.ts';
import type { MarketStrategy, OrderIntent } from '../strategy.ts';
import type { BookSnapshot } from './market.ts';

export type MakerOrderIntent = Extract<QuoteLifecycleEvent, { kind: 'intent' }>;

export function decideMakerOrders(strategy: MarketStrategy<BookSnapshot, bigint, OrderIntent[]>, journal: Pick<OrderJournal, 'position'>,
  book: BookSnapshot, namespace: string, at: number): MakerOrderIntent[] {
  return strategy.decide(book, journal.position).map(order => {
    if (order.policy !== 'post-only') throw new Error('Phoenix maker orders must be post-only.');
    return { kind: 'intent', at, clientOrderId: clientOrderId(namespace, at, book.slot, order.side), side: order.side,
      requestedBaseLots: String(order.baseLots), limitPriceQuoteLotsPerSol: String(order.limitPriceQuoteLotsPerSol) };
  });
}

export function recordMakerIntents(journal: OrderJournal, intents: readonly MakerOrderIntent[]) {
  return journal.append(intents.map(intent => ({ kind: 'intent', orderId: intent.clientOrderId,
    eventId: intent.clientOrderId + ':intent', receivedAt: intent.at, side: intent.side, requestedBaseLots: intent.requestedBaseLots,
    limitPriceQuoteLotsPerUnit: intent.limitPriceQuoteLotsPerSol })));
}

export function recordPaperOrderEvent(journal: OrderJournal, event: Exclude<QuoteLifecycleEvent, MakerOrderIntent>, sequence: number) {
  const orderId = event.clientOrderId;
  const identity = { orderId, receivedAt: event.at };
  if (event.kind === 'paper-accepted') {
    journal.append([{ ...identity, kind: 'ack', eventId: orderId + ':ack', acceptedBaseLots: event.acceptedBaseLots, venueOrderId: String(event.paperQuoteId) }]);
  } else if (event.kind === 'paper-fill') {
    journal.append([{ ...identity, kind: 'fill', eventId: orderId + ':paper-fill:' + sequence, filledBaseLots: event.filledBaseLots }]);
  } else {
    const order = journal.order(orderId);
    if (!order) throw new Error('Paper terminal event has no order intent.');
    if (order.status === 'pending') {
      journal.append([{ ...identity, kind: 'rejected', eventId: orderId + ':rejected' }]);
    } else if (order.status === 'open' || order.status === 'cancel-pending') {
      journal.append([{ ...identity, kind: 'cancelled', eventId: orderId + ':cancelled',
        releasedBaseLots: String(BigInt(order.acceptedBaseLots) - BigInt(order.filledBaseLots)) }]);
    }
  }
}
