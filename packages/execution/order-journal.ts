import { closeSync, openSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { document } from './artifacts.ts';
import type { OrderSide } from './strategy.ts';

type Identity = { eventId: string; orderId: string; receivedAt: number };
export type OrderJournalEvent = Identity & (
  { kind: 'intent'; side: OrderSide; requestedBaseLots: string; limitPriceQuoteLotsPerUnit: string } |
  { kind: 'ack'; acceptedBaseLots: string; venueOrderId?: string } |
  { kind: 'fill'; filledBaseLots: string } |
  { kind: 'cancel-requested' | 'cancel-rejected' | 'rejected' } |
  { kind: 'cancelled'; releasedBaseLots: string });

type OrderState = { orderId: string; side: OrderSide; limitPriceQuoteLotsPerUnit: string; requestedBaseLots: string;
  status: 'pending' | 'open' | 'cancel-pending' | 'filled' | 'cancelled' | 'rejected'; venueOrderId?: string;
  acceptedBaseLots: string; filledBaseLots: string; releasedBaseLots: string };
type Ledger = { orders: Map<string, OrderState>; position: bigint };
type StoredEvent = { event: OrderJournalEvent; content: string };

function lots(value: string, positive = false) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,24})$/.test(value) || positive && value === '0') throw new Error('Invalid order journal quantity.');
  return BigInt(value);
}

function apply(state: Ledger, event: OrderJournalEvent, existing: OrderState | undefined) {
  if (event.kind === 'intent') {
    if (existing || !['buy', 'sell'].includes(event.side)) throw new Error('Invalid or repeated order intent.');
    lots(event.requestedBaseLots, true);
    lots(event.limitPriceQuoteLotsPerUnit);
    state.orders.set(event.orderId, { orderId: event.orderId, side: event.side, requestedBaseLots: event.requestedBaseLots,
      limitPriceQuoteLotsPerUnit: event.limitPriceQuoteLotsPerUnit, status: 'pending', acceptedBaseLots: '0', filledBaseLots: '0', releasedBaseLots: '0' });
    return;
  }
  if (!existing) throw new Error('Order event has no journaled intent.');
  const order = { ...existing };
  const remaining = lots(order.acceptedBaseLots) - lots(order.filledBaseLots);
  const working = order.status === 'open' || order.status === 'cancel-pending';
  switch (event.kind) {
    case 'ack':
      if (order.status !== 'pending' || lots(event.acceptedBaseLots, true) > lots(order.requestedBaseLots)) throw new Error('Order acknowledgment disagrees with the intent.');
      order.status = 'open';
      order.acceptedBaseLots = event.acceptedBaseLots;
      if (event.venueOrderId !== undefined) order.venueOrderId = event.venueOrderId;
      break;
    case 'fill': {
      const filled = lots(event.filledBaseLots, true);
      if (!working || filled > remaining) throw new Error('Fill exceeds the working order quantity.');
      order.filledBaseLots = String(lots(order.filledBaseLots) + filled);
      state.position += order.side === 'buy' ? filled : -filled;
      if (filled === remaining) order.status = 'filled';
      break;
    }
    case 'cancel-requested':
      if (!working) throw new Error('Cancel request has no working order.');
      order.status = 'cancel-pending';
      break;
    case 'cancel-rejected':
      if (order.status !== 'cancel-pending') throw new Error('Cancel rejection has no pending cancel.');
      order.status = 'open';
      break;
    case 'cancelled':
      if (!working || lots(event.releasedBaseLots, true) !== remaining) throw new Error('Cancellation disagrees with the unfilled quantity.');
      order.status = 'cancelled';
      order.releasedBaseLots = event.releasedBaseLots;
      break;
    case 'rejected':
      if (order.status !== 'pending') throw new Error('Only an unacknowledged order can be rejected.');
      order.status = 'rejected';
      break;
    default: throw new Error('Unknown order journal event.');
  }
  state.orders.set(event.orderId, order);
}

export function createOrderJournal(initialPosition = 0n) {
  const state: Ledger = { orders: new Map(), position: initialPosition };
  const seen = new Map<string, StoredEvent>();
  function prepare(events: readonly OrderJournalEvent[]) {
    const staged: Ledger = { orders: new Map(), position: state.position };
    const additions = new Map<string, StoredEvent>();
    for (const event of events) {
      if (!event.orderId || !event.eventId || !Number.isSafeInteger(event.receivedAt) || event.receivedAt <= 0) throw new Error('Invalid order journal event.');
      const { receivedAt: _receivedAt, ...identity } = event;
      const content = document(identity);
      const existing = seen.get(event.eventId) ?? additions.get(event.eventId);
      if (existing) {
        if (existing.content !== content) throw new Error('Conflicting events share an order journal ID.');
        continue;
      }
      apply(staged, event, staged.orders.get(event.orderId) ?? state.orders.get(event.orderId));
      additions.set(event.eventId, { event, content });
    }
    return { events: [...additions.values()].map(record => record.event), commit() {
      state.position = staged.position;
      for (const [id, order] of staged.orders) state.orders.set(id, order);
      for (const [id, record] of additions) seen.set(id, record);
    } };
  }
  return {
    prepare,
    append(events: readonly OrderJournalEvent[]) { const batch = prepare(events); batch.commit(); return batch.events.length; },
    get position() { return state.position; },
    order(id: string) { const order = state.orders.get(id); return order && { ...order }; },
    snapshot() { return { positionBaseLots: String(state.position), orders: [...state.orders.values()].map(order => ({ ...order })) }; },
  };
}

export type OrderJournal = Omit<ReturnType<typeof createOrderJournal>, 'prepare'>;

export function openOrderJournal(path: string, scope: string) {
  if (!scope || path === ':memory:') throw new Error('A durable order journal needs a file and a run scope.');
  closeSync(openSync(path, 'a', 0o600));
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS order_events (seq INTEGER PRIMARY KEY, scope TEXT NOT NULL, event_id TEXT NOT NULL,
        payload TEXT NOT NULL, UNIQUE(scope, event_id)) STRICT;
      CREATE INDEX IF NOT EXISTS order_event_scope_sequence ON order_events(scope, seq);`);
    const journal = createOrderJournal();
    const read = db.prepare('SELECT seq, event_id, payload FROM order_events WHERE scope = ? AND seq > ? ORDER BY seq');
    const insert = db.prepare('INSERT INTO order_events (scope, event_id, payload) VALUES (?, ?, ?)');
    let cursor = 0;
    function refresh() {
      const rows = read.all(scope, cursor) as { seq: number; event_id: string; payload: string }[];
      if (!rows.length) return;
      const events = rows.map(row => {
        const event = JSON.parse(row.payload) as OrderJournalEvent;
        if (row.event_id !== event.eventId) throw new Error('Order journal record identity does not match its payload.');
        return event;
      });
      journal.append(events);
      cursor = rows[rows.length - 1].seq;
    }
    refresh();
    return {
      append(events: readonly OrderJournalEvent[]) {
        if (!events.length) return 0;
        db.exec('BEGIN IMMEDIATE');
        try {
          refresh();
          const batch = journal.prepare(events);
          let through = cursor;
          for (const event of batch.events) through = Number(insert.run(scope, event.eventId, document(event)).lastInsertRowid);
          db.exec('COMMIT');
          batch.commit();
          cursor = through;
          return batch.events.length;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
      get position() { refresh(); return journal.position; },
      order(id: string) { refresh(); return journal.order(id); },
      snapshot() { refresh(); return journal.snapshot(); },
      close() { db.close(); },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
