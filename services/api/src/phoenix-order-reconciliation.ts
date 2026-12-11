import { isAddress } from '@solana/kit';
import type { QuoteLifecycleEvent } from './maker-order-evidence.ts';
import { document } from './replay-artifact.ts';
import type { OrderSide } from './strategy-runtime.ts';

export const accountProtocol = 'v0cap-phoenix-order-observations-v1';
const integerText = /^(0|[1-9]\d*)$/;
const signaturePattern = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
type Cursor = { slot: number; slotIndex: number; instructionIndex?: number; eventIndex: number; signature: string | null };
type VenueOrder = { orderSequenceNumber: string; side: OrderSide; limitPriceQuoteLotsPerSol: string };
type AccountEvent = { receivedAt: number; venueAt?: number } & (
  | { kind: 'submitted' | 'cancel-requested' | 'rejected'; clientOrderId: string }
  | ({ kind: 'ack'; clientOrderId: string; acceptedBaseLots: string } & Cursor & VenueOrder)
  | ({ kind: 'fill'; filledBaseLots: string; remainingBaseLots: string } & Cursor & VenueOrder)
  | ({ kind: 'cancelled'; releasedBaseLots: string } & Cursor & VenueOrder)
  | ({ kind: 'history-cancel'; clientOrderId: string; releasedBaseLots: string; venueAt: number } & VenueOrder)
);
type ChainEvent = Extract<AccountEvent, Cursor>;
type PaperOrder = { intent: Extract<QuoteLifecycleEvent, { kind: 'intent' }>; accepted?: number; acceptedLots?: bigint;
  paperQuoteId?: number; filled: bigint; firstFillAt?: number; ended?: string; endedAt?: number };
export type PublicFillComparison = { paperQuoteId: number; relation: 'at-price' | 'through'; publicBaseLots: string; modeledFillBaseLots: string };
type ObservedOrder = { submittedAt?: number; cancelRequestedAt?: number; rejectedAt?: number;
  ack?: Extract<ChainEvent, { kind: 'ack' }>; fills: Extract<ChainEvent, { kind: 'fill' }>[]; filled: bigint;
  terminal?: Extract<ChainEvent, { kind: 'fill' | 'cancelled' }>;
  cancellation?: Extract<AccountEvent, { kind: 'history-cancel' }>; inventoryAfterTerminal?: bigint };

function unsigned(value: unknown, bits = 64) {
  return typeof value === 'string' && value.length <= 39 && integerText.test(value) && BigInt(value) < 2n ** BigInt(bits);
}

function positive(value: unknown) { return unsigned(value) && value !== '0'; }
function time(value: unknown) { return Number.isSafeInteger(value) && Number(value) > 0; }
const orderKey = (event: VenueOrder) => [event.side, event.limitPriceQuoteLotsPerSol, event.orderSequenceNumber].join(':');
const cursorParts = (event: Cursor) => [event.slot, event.slotIndex, event.instructionIndex ?? 0, event.eventIndex];
const cursorKey = (event: Cursor) => cursorParts(event).join(':');
const realCursor = ({ slot, slotIndex, instructionIndex, eventIndex, signature }: Cursor) => ({ slot, slotIndex, instructionIndex, eventIndex, signature });
const byCursor = (a: Cursor, b: Cursor) => a.slot - b.slot || a.slotIndex - b.slotIndex ||
  (a.instructionIndex ?? 0) - (b.instructionIndex ?? 0) || a.eventIndex - b.eventIndex;
const latency = (first?: number, later?: number) => first !== undefined && later !== undefined && later >= first ? later - first : null;
const absolute = (amount: bigint) => amount < 0n ? -amount : amount;

function parseAccountEvent(value: unknown, history: boolean): AccountEvent {
  const row = value as AccountEvent;
  if (!row || !time(row.receivedAt)) throw new Error('Invalid Phoenix event receipt time.');
  if (history && (!time(row.venueAt) || Number(row.venueAt) > row.receivedAt)) throw new Error('Invalid Phoenix history event time.');
  if (row.kind === 'submitted' || row.kind === 'cancel-requested' || row.kind === 'rejected') {
    if (!unsigned(row.clientOrderId, 128)) throw new Error('Invalid Phoenix client order ID.');
    return row;
  }
  if (row.kind === 'history-cancel' && history && unsigned(row.clientOrderId, 128) && positive(row.releasedBaseLots) &&
      (row.side === 'buy' || row.side === 'sell') && positive(row.limitPriceQuoteLotsPerSol) && unsigned(row.orderSequenceNumber)) return row;
  if (row.kind !== 'ack' && row.kind !== 'fill' && row.kind !== 'cancelled') throw new Error('Unknown Phoenix account event.');
  if (!time(row.slot) || !Number.isSafeInteger(row.slotIndex) || row.slotIndex < 0 ||
      (row.instructionIndex !== undefined && (!Number.isSafeInteger(row.instructionIndex) || row.instructionIndex < 0)) ||
      !Number.isSafeInteger(row.eventIndex) || row.eventIndex < 0 ||
      (!(history && row.kind === 'ack' && row.signature === null) && (typeof row.signature !== 'string' || !signaturePattern.test(row.signature))) ||
      (row.side !== 'buy' && row.side !== 'sell') || !positive(row.limitPriceQuoteLotsPerSol) || !unsigned(row.orderSequenceNumber)) {
    throw new Error('Invalid Phoenix order identity or Solana cursor.');
  }
  if ((row.kind === 'ack' && (!unsigned(row.clientOrderId, 128) || !positive(row.acceptedBaseLots))) ||
      (row.kind === 'fill' && (!positive(row.filledBaseLots) || !unsigned(row.remainingBaseLots))) ||
      (row.kind === 'cancelled' && !positive(row.releasedBaseLots))) throw new Error('Invalid Phoenix order quantities.');
  return row;
}

export function parseAccountEvidence(value: unknown, expected: { market: string; inputSha256: string; quoteLifecycleSha256: string }) {
  const evidence = value as { protocol: string; source: 'fixture' | 'account-export' | 'phoenix-history' | 'phoenix-history-fixture'; trader: string; market: string;
    inputSha256: string; quoteLifecycleSha256: string; initialPositionBaseLots: string | null; endingPositionBaseLots?: string; events: unknown[] };
  const history = evidence?.source === 'phoenix-history' || evidence?.source === 'phoenix-history-fixture';
  if (!evidence || evidence.protocol !== accountProtocol ||
      (!history && evidence.source !== 'fixture' && evidence.source !== 'account-export') || typeof evidence.trader !== 'string' || !isAddress(evidence.trader) ||
      evidence.market !== expected.market || evidence.inputSha256 !== expected.inputSha256 ||
      evidence.quoteLifecycleSha256 !== expected.quoteLifecycleSha256 || !Array.isArray(evidence.events)) {
    throw new Error('Account evidence must identify a trader and match the exact Phoenix paper run.');
  }
  function validPosition(value: unknown) { return typeof value === 'string' && unsigned(value.startsWith('-') ? value.slice(1) : value); }
  if ((!(history && evidence.initialPositionBaseLots === null) && !validPosition(evidence.initialPositionBaseLots)) ||
      (evidence.initialPositionBaseLots === null && evidence.endingPositionBaseLots !== undefined) ||
      (evidence.endingPositionBaseLots !== undefined && !validPosition(evidence.endingPositionBaseLots))) throw new Error('Invalid inventory checkpoint.');
  return { ...evidence, history, events: evidence.events.map(event => parseAccountEvent(event, history)) };
}

function paperOrders(lifecycle: QuoteLifecycleEvent[]) {
  const orders = new Map<string, PaperOrder>();
  for (const event of lifecycle) {
    const id = event.clientOrderId;
    const existing = orders.get(id);
    if (!time(event.at) || !unsigned(id, 128)) throw new Error('Invalid paper intent timestamp or ID.');
    if (event.kind === 'intent') {
      if (existing || !positive(event.requestedBaseLots) || !positive(event.limitPriceQuoteLotsPerSol) ||
          (event.side !== 'buy' && event.side !== 'sell')) throw new Error('Invalid or repeated paper intent.');
      orders.set(id, { intent: event, filled: 0n });
      continue;
    }
    if (!existing || existing.ended || event.at < existing.intent.at) throw new Error('A paper event has no live intent.');
    if (event.kind === 'paper-accepted') {
      if (existing.accepted !== undefined || !positive(event.acceptedBaseLots) ||
          BigInt(event.acceptedBaseLots) > BigInt(existing.intent.requestedBaseLots)) throw new Error('Invalid paper acceptance.');
      existing.accepted = event.at;
      existing.acceptedLots = BigInt(event.acceptedBaseLots);
      existing.paperQuoteId = event.paperQuoteId;
    } else if (event.kind === 'paper-fill') {
      if (existing.accepted === undefined || event.at < existing.accepted || !positive(event.filledBaseLots)) throw new Error('Invalid paper fill.');
      existing.filled += BigInt(event.filledBaseLots);
      if (existing.filled > existing.acceptedLots!) throw new Error('Paper order overfilled.');
      existing.firstFillAt ??= event.at;
    } else if (event.kind === 'paper-ended') {
      if (existing.accepted !== undefined && event.at < existing.accepted) throw new Error('Paper order ended before acceptance.');
      existing.ended = event.reason;
      existing.endedAt = event.at;
    } else throw new Error('Unknown paper lifecycle event.');
  }
  if ([...orders.values()].some(row => row.ended === undefined)) throw new Error('The paper lifecycle is incomplete.');
  return orders;
}

export function reconcileMakerOrders(lifecycle: QuoteLifecycleEvent[], evidence?: ReturnType<typeof parseAccountEvidence>,
  publicFills: PublicFillComparison[] = []) {
  const paper = paperOrders(lifecycle);
  const acceptedIds = new Set([...paper.values()].map(row => row.paperQuoteId).filter(id => id !== undefined));
  const publicByQuote = new Map<number, { atPrice: bigint; through: bigint; modeled: bigint }>();
  for (const fill of publicFills) {
    if (!acceptedIds.has(fill.paperQuoteId) || (fill.relation !== 'at-price' && fill.relation !== 'through') ||
        !positive(fill.publicBaseLots) || !unsigned(fill.modeledFillBaseLots)) throw new Error('Invalid public fill comparison.');
    const volume = publicByQuote.get(fill.paperQuoteId) ?? { atPrice: 0n, through: 0n, modeled: 0n };
    volume[fill.relation === 'at-price' ? 'atPrice' : 'through'] += BigInt(fill.publicBaseLots);
    volume.modeled += BigInt(fill.modeledFillBaseLots);
    publicByQuote.set(fill.paperQuoteId, volume);
  }
  const observed = new Map<string, ObservedOrder>();
  const venue = new Map<string, ObservedOrder>();
  const chain = new Map<string, { event: ChainEvent; content: string }>();
  const transactionSignatures = new Map<string, string>();
  const cancellations = new Map<string, Extract<AccountEvent, { kind: 'history-cancel' }>>();
  let duplicates = 0;
  function requireIntent(id: string) {
    const order = paper.get(id);
    if (!order) throw new Error('An account event references an unknown client order ID.');
    const actual = observed.get(id) ?? { fills: [], filled: 0n };
    observed.set(id, actual);
    return { actual, intent: order.intent };
  }

  for (const event of evidence?.events ?? []) {
    if (event.kind === 'history-cancel') {
      if (cancellations.has(event.clientOrderId)) throw new Error('Repeated Phoenix history cancellation.');
      cancellations.set(event.clientOrderId, event);
      continue;
    }
    if (event.kind === 'ack' || event.kind === 'fill' || event.kind === 'cancelled') {
      const transaction = event.slot + ':' + event.slotIndex;
      const signature = transactionSignatures.get(transaction);
      if (signature && event.signature && event.signature !== signature) throw new Error('A Solana transaction cursor has conflicting signatures.');
      if (event.signature) transactionSignatures.set(transaction, event.signature);
      const key = cursorKey(event);
      const { receivedAt, ...payload } = event;
      const content = document(payload);
      const existing = chain.get(key);
      if (existing) {
        if (existing.content !== content) throw new Error('Conflicting account events share a Solana cursor.');
        duplicates++;
      }
      if (!existing || receivedAt < existing.event.receivedAt) chain.set(key, { event, content });
    } else {
      const { actual, intent } = requireIntent(event.clientOrderId);
      if (event.receivedAt < intent.at) throw new Error('A local order event predates its intent.');
      const field = event.kind === 'submitted' ? 'submittedAt' : event.kind === 'cancel-requested' ? 'cancelRequestedAt' : 'rejectedAt';
      if (actual[field] !== undefined) duplicates++;
      actual[field] = Math.min(actual[field] ?? Infinity, event.receivedAt);
    }
  }

  let inventory = BigInt(evidence?.initialPositionBaseLots ?? '0');
  const unmatched = [];
  const events = [...chain.values()].map(row => row.event).sort(byCursor);
  for (const event of events) {
    const key = orderKey(event);
    if (event.kind === 'ack') {
      const { actual, intent } = requireIntent(event.clientOrderId);
      if (actual.rejectedAt !== undefined || actual.ack || venue.has(key) ||
          event.receivedAt < intent.at ||
          intent.side !== event.side || intent.limitPriceQuoteLotsPerSol !== event.limitPriceQuoteLotsPerSol ||
          BigInt(event.acceptedBaseLots) > BigInt(intent.requestedBaseLots)) throw new Error('Phoenix acknowledgment conflicts with its order intent.');
      actual.ack = event;
      venue.set(key, actual);
      continue;
    }
    const actual = venue.get(key);
    if (!actual?.ack) { unmatched.push(event); continue; }
    if (event.receivedAt < paper.get(actual.ack.clientOrderId)!.intent.at) throw new Error('A Phoenix order event predates its intent.');
    if (actual.terminal) throw new Error('A Phoenix order changed after its terminal Solana event.');
    const remaining = BigInt(actual.ack.acceptedBaseLots) - actual.filled;
    if (event.kind === 'fill') {
      const filled = BigInt(event.filledBaseLots);
      if (filled > remaining || BigInt(event.remainingBaseLots) !== remaining - filled) throw new Error('Phoenix fill residual does not reconcile.');
      inventory += event.side === 'buy' ? filled : -filled;
      actual.fills.push(event);
      actual.filled += filled;
      if (event.remainingBaseLots !== '0') continue;
    } else if (BigInt(event.releasedBaseLots) !== remaining) throw new Error('Phoenix cancel residual does not reconcile.');
    actual.terminal = event;
    if (evidence?.initialPositionBaseLots !== null) actual.inventoryAfterTerminal = inventory;
  }
  for (const [id, event] of cancellations) {
    const { actual } = requireIntent(id);
    if (!actual.ack || actual.terminal || orderKey(actual.ack) !== orderKey(event) ||
        BigInt(event.releasedBaseLots) !== BigInt(actual.ack.acceptedBaseLots) - actual.filled ||
        [actual.ack, ...actual.fills].some(row => row.venueAt! > event.venueAt)) throw new Error('Phoenix cancellation checkpoint does not reconcile.');
    actual.cancellation = event;
  }

  let matched = 0;
  let absoluteError = 0n;
  let signedError = 0n;
  const orders = [...paper.values()].map(row => {
    const publicMatch = row.paperQuoteId === undefined ? undefined : publicByQuote.get(row.paperQuoteId);
    if (publicMatch && publicMatch.modeled !== row.filled) throw new Error('Public fill comparison differs from the paper fill ledger.');
    const actual = observed.get(row.intent.clientOrderId);
    const accepted = actual?.ack;
    const finished = actual?.terminal;
    const cancellation = actual?.cancellation;
    const comparable = accepted && (finished || cancellation) && row.acceptedLots === BigInt(accepted.acceptedBaseLots);
    const fillError = comparable ? actual.filled - row.filled : null;
    if (fillError !== null) {
      matched++;
      absoluteError += absolute(fillError);
      signedError += fillError;
    }
    const first = actual?.fills.length ? Math.min(...actual.fills.map(fill => fill.receivedAt)) : undefined;
    const paperFillLatency = latency(row.accepted, row.firstFillAt);
    const venueFillLatency = evidence?.history ? null : latency(accepted?.receivedAt, first);
    const paperLifetime = latency(row.accepted, row.endedAt);
    const venueLifetime = evidence?.history ? null : latency(accepted?.receivedAt, finished?.receivedAt);
    const whileCancelling = actual?.fills.filter(fill => actual.cancelRequestedAt !== undefined && fill.receivedAt >= actual.cancelRequestedAt &&
      (finished?.kind !== 'cancelled' || fill.receivedAt <= finished.receivedAt)) ?? [];
    const lateFills = finished?.kind === 'cancelled' ? actual?.fills.filter(fill => fill.receivedAt > finished.receivedAt).length ?? 0 : 0;
    const status = finished?.kind === 'fill' ? 'filled' : finished?.kind === 'cancelled' || cancellation ? 'cancelled' :
      actual?.rejectedAt !== undefined ? 'rejected' : actual?.cancelRequestedAt !== undefined ? 'cancel-pending' :
        accepted ? 'open' : actual?.submittedAt !== undefined ? 'submitted' : 'unobserved';
    return { ...row.intent, paper: { acceptedBaseLots: row.acceptedLots?.toString() ?? null, filledBaseLots: String(row.filled),
      ended: row.ended, firstFillAfterAckMs: paperFillLatency, workingDurationMs: paperLifetime },
    publicPrints: { atPriceBaseLots: String(publicMatch?.atPrice ?? 0n), throughPriceBaseLots: String(publicMatch?.through ?? 0n) },
    observed: { status, orderSequenceNumber: accepted?.orderSequenceNumber ?? null, acceptedBaseLots: accepted?.acceptedBaseLots ?? null,
      filledBaseLots: accepted ? String(actual.filled) : null, acknowledgement: accepted ? realCursor(accepted) : null,
      acknowledgementVenueAt: accepted?.venueAt ?? null, cancellationVenueAt: cancellation?.venueAt ?? null,
      terminal: finished ? realCursor(finished) : null, fills: actual?.fills.map(fill => ({ ...realCursor(fill), receivedAt: fill.receivedAt, venueAt: fill.venueAt ?? null,
        filledBaseLots: fill.filledBaseLots, remainingBaseLots: fill.remainingBaseLots })) ?? [],
      releasedBaseLots: cancellation?.releasedBaseLots ?? (finished?.kind === 'cancelled' ? finished.releasedBaseLots : null),
      submitToAckMs: evidence?.history ? null : latency(actual?.submittedAt, accepted?.receivedAt),
      firstFillAfterAckMs: venueFillLatency, workingDurationMs: venueLifetime, cancelRequestedAt: actual?.cancelRequestedAt ?? null,
      cancelToTerminalMs: latency(actual?.cancelRequestedAt, finished?.receivedAt),
      fillsObservedWhileCancelPending: whileCancelling.length, fillsDeliveredAfterCancel: lateFills,
      inventoryAfterTerminalBaseLots: actual?.inventoryAfterTerminal?.toString() ?? null },
    observedMinusPaperFilledBaseLots: fillError?.toString() ?? null,
    firstFillLatencyDifferenceMs: venueFillLatency !== null && paperFillLatency !== null ? venueFillLatency - paperFillLatency : null,
    workingDurationDifferenceMs: venueLifetime !== null && paperLifetime !== null ? venueLifetime - paperLifetime : null };
  });
  const checkpoint = evidence?.endingPositionBaseLots;
  const positionDifference = checkpoint === undefined ? null : BigInt(checkpoint) - inventory;
  return { orders, unmatched, summary: { evidenceSource: evidence?.source ?? 'paper-only', quoteIntents: orders.length,
    paperAccepted: orders.filter(row => row.paper.acceptedBaseLots !== null).length,
    venueAcknowledged: venue.size, terminalOrdersCompared: matched, duplicateEvents: duplicates, unmatchedVenueEvents: unmatched.length,
    totalAbsoluteFillErrorBaseLots: matched ? String(absoluteError) : null, totalSignedFillErrorBaseLots: matched ? String(signedError) : null,
    inventoryFromMatchedFillsBaseLots: evidence && evidence.initialPositionBaseLots !== null ? String(inventory) : null,
    matchedFillInventoryChangeBaseLots: evidence ? String(inventory - BigInt(evidence.initialPositionBaseLots ?? '0')) : null,
    endingPositionCheckpointBaseLots: checkpoint ?? null,
    positionDifferenceBaseLots: positionDifference?.toString() ?? null,
    positionCheck: positionDifference === null ? 'unavailable' : positionDifference === 0n && !unmatched.length ? 'matched' : 'unreconciled' } };
}
