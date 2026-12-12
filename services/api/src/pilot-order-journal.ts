import type { OrderJournal, OrderJournalEvent } from '@market-reps/execution';
import { makerQuoter, pilotLimits } from '@market-reps/execution/phoenix';
import type { BookSnapshot } from '@market-reps/execution/phoenix/tape';
import type { PilotIntent } from './phoenix-pilot-venue.ts';
import type { reconcileMakerOrders } from './phoenix-order-reconciliation.ts';

type ReportOrder = ReturnType<typeof reconcileMakerOrders>['orders'][number];
export type PilotCancellation = { submittedAt: number; orderSequenceNumbers: string[] };

export function nextMakerPilotQuotes(journal: OrderJournal, book: BookSnapshot, tick: bigint) {
  return makerQuoter(tick, BigInt(pilotLimits.quoteBaseLots), BigInt(pilotLimits.maxInventoryBaseLots)).decide(book, journal.position);
}

export function recordPilotPlacement(journal: OrderJournal, intents: PilotIntent[]) {
  return journal.append(intents.map(intent => ({ kind: 'intent', orderId: intent.clientOrderId,
    eventId: intent.clientOrderId + ':intent', receivedAt: intent.at, side: intent.side, requestedBaseLots: intent.requestedBaseLots,
    limitPriceQuoteLotsPerUnit: intent.limitPriceQuoteLotsPerSol })));
}

export function recordPilotCancelRequest(journal: OrderJournal, cancellation: PilotCancellation) {
  const events = journal.snapshot().orders.flatMap(order => order.status === 'open' && order.venueOrderId &&
    cancellation.orderSequenceNumbers.includes(order.venueOrderId) ? [{ kind: 'cancel-requested' as const,
      orderId: order.orderId, eventId: order.orderId + ':cancel-requested', receivedAt: cancellation.submittedAt }] : []);
  return journal.append(events);
}

export function recordPilotRejection(journal: OrderJournal, receivedAt: number, cancellation?: PilotCancellation) {
  const events = journal.snapshot().orders.flatMap<OrderJournalEvent>(order => {
    const identity = { orderId: order.orderId, receivedAt };
    if (cancellation) {
      return order.status === 'cancel-pending' && order.venueOrderId && cancellation.orderSequenceNumbers.includes(order.venueOrderId)
        ? [{ ...identity, kind: 'cancel-rejected' as const, eventId: order.orderId + ':cancel-rejected' }] : [];
    }
    return order.status === 'pending' ? [{ ...identity, kind: 'rejected' as const, eventId: order.orderId + ':rejected' }] : [];
  });
  return journal.append(events);
}

export function recordPilotObservation(journal: OrderJournal, rows: Pick<ReportOrder, 'clientOrderId' | 'observed'>[], at: number,
  cancellation?: PilotCancellation) {
  const events: OrderJournalEvent[] = [];
  for (const { clientOrderId: orderId, observed } of rows) {
    const venueOrderId = observed.orderSequenceNumber;
    if (!venueOrderId || !observed.acceptedBaseLots) continue;
    const current = journal.order(orderId);
    events.push({ kind: 'ack', orderId, eventId: orderId + ':ack', receivedAt: at, acceptedBaseLots: observed.acceptedBaseLots, venueOrderId });
    if (cancellation?.orderSequenceNumbers.includes(venueOrderId) && (current?.status === 'pending' || current?.status === 'open')) {
      events.push({ kind: 'cancel-requested', orderId, eventId: orderId + ':cancel-requested', receivedAt: cancellation.submittedAt });
    }
    for (const fill of observed.fills) {
      const cursor = [fill.slot, fill.slotIndex, fill.instructionIndex, fill.eventIndex].join(':');
      events.push({ kind: 'fill', orderId, eventId: orderId + ':fill:' + cursor, receivedAt: fill.receivedAt, filledBaseLots: fill.filledBaseLots });
    }
    if (observed.status === 'cancelled' && observed.releasedBaseLots !== null) {
      events.push({ kind: 'cancelled', orderId, eventId: orderId + ':cancelled', receivedAt: at, releasedBaseLots: observed.releasedBaseLots });
    }
  }
  return journal.append(events);
}
