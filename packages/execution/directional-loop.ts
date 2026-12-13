import { createOrderedLoop } from './event-loop.ts';
import { createOrderJournal } from './order-journal.ts';
import type { OrderJournal, OrderJournalEvent } from './order-journal.ts';

export type DirectionalLeg = 'entry' | 'exit';
export type DirectionalProposal = { leg: DirectionalLeg; decisionAt: number; arrivalAt: number; reduceBaseLots?: bigint };
export type DirectionalTerms = { requestedBaseLots: string; limitPriceQuoteLotsPerUnit: string };
export type DirectionalIntent = Omit<DirectionalProposal, 'reduceBaseLots'> & { orderId: number; terms?: DirectionalTerms };

export type DirectionalEvent = { kind: 'market'; windowAt: number } | { kind: 'timer'; action: 'exit' | 'arrival' } |
  { kind: 'account'; orderId: number; filledBaseLots: string } | { kind: 'funding'; effectiveAt: number; rateQuoteLotsPerBaseLot: string };

type Transition = { kind: 'intent' | 'arrival'; intent: DirectionalIntent } | { kind: 'skip'; reason: 'entry-cutoff' | 'position' | 'order-pending' | 'window-limit' } |
  { kind: 'account'; intent: DirectionalIntent; before: bigint; after: bigint } |
  { kind: 'funding'; position: bigint; payment: bigint };

export function startDirectionalLoop(startedAt: number, policy: { holdMs: number; latencyMs: number; entryCutoffAt?: number; deferredSettlement?: boolean },
  price: (proposal: DirectionalProposal) => DirectionalTerms | undefined, journal: OrderJournal = createOrderJournal()) {
  let lastEntryWindow: number | undefined;
  let pending: DirectionalIntent | undefined;
  let awaitingAccount = false;
  let exitDueAt = Infinity;
  const fundingTimes = new Set<number>();
  const inventory: { at: number; position: bigint }[] = [];

  const loop = createOrderedLoop<DirectionalEvent, Transition>(startedAt, ({ event, sequence, receivedAt: at }) => {
    if (awaitingAccount && !policy.deferredSettlement && event.kind !== 'account') throw new Error('A directional arrival is missing its paper account event.');
    const position = journal.position;
    function submit(leg: DirectionalLeg): Transition {
      const proposal: DirectionalProposal = { leg, decisionAt: at, arrivalAt: at + policy.latencyMs,
        ...(leg === 'exit' && { reduceBaseLots: position }) };
      pending = { leg, decisionAt: at, arrivalAt: proposal.arrivalAt, orderId: sequence, terms: price(proposal) };
      if (pending.terms) {
        journal.append([{ kind: 'intent', eventId: sequence + ':intent', orderId: String(sequence), receivedAt: at,
          side: leg === 'entry' ? 'buy' : 'sell', ...pending.terms }]);
      }
      return { kind: 'intent', intent: pending };
    }
    switch (event.kind) {
      case 'market':
        if (!Number.isSafeInteger(event.windowAt) || event.windowAt > at) throw new Error('Invalid directional decision window.');
        if (at >= (policy.entryCutoffAt ?? Infinity)) return { kind: 'skip', reason: 'entry-cutoff' };
        if (position) return { kind: 'skip', reason: 'position' };
        if (pending) return { kind: 'skip', reason: 'order-pending' };
        if (lastEntryWindow === event.windowAt) return { kind: 'skip', reason: 'window-limit' };
        lastEntryWindow = event.windowAt;
        return submit('entry');
      case 'timer':
        if (event.action === 'exit') {
          if (!position || pending || (policy.deferredSettlement ? at < exitDueAt : at !== exitDueAt)) throw new Error('Unexpected directional exit timer.');
          exitDueAt = Infinity;
          return submit('exit');
        }
        if (!pending || awaitingAccount || at !== pending.arrivalAt) throw new Error('Unexpected directional order arrival.');
        awaitingAccount = true;
        return { kind: 'arrival', intent: pending };
      case 'account': {
        if (!awaitingAccount || !pending || pending.orderId !== event.orderId || (policy.deferredSettlement ? at < pending.arrivalAt : at !== pending.arrivalAt) ||
            !/^\d{1,25}$/.test(event.filledBaseLots)) throw new Error('Paper account event does not match the directional order.');
        const filled = BigInt(event.filledBaseLots);
        if (filled > BigInt(pending.terms?.requestedBaseLots ?? '0') || (pending.leg === 'exit' && filled > position)) {
          throw new Error('Paper account fill exceeded the directional order or position.');
        }
        if (filled > 0n && fundingTimes.has(at)) throw new Error('A simulated fill and a Phoenix funding event share a timestamp. Settlement ordering is ambiguous.');
        const intent = pending;
        if (intent.terms) {
          const orderId = String(intent.orderId);
          const identity = { orderId, receivedAt: at };
          const report: OrderJournalEvent[] = [{ ...identity, kind: 'ack', eventId: orderId + ':ack', acceptedBaseLots: intent.terms.requestedBaseLots }];
          if (filled > 0n) report.push({ ...identity, kind: 'fill', eventId: orderId + ':fill', filledBaseLots: event.filledBaseLots });
          const remainder = BigInt(intent.terms.requestedBaseLots) - filled;
          if (remainder > 0n) report.push({ ...identity, kind: 'cancelled', eventId: orderId + ':ioc-end', releasedBaseLots: String(remainder) });
          journal.append(report);
        }
        const after = journal.position;
        if (filled > 0n) {
          if (intent.leg === 'entry') exitDueAt = at + policy.holdMs;
          inventory.push({ at, position: after });
        }
        if (policy.deferredSettlement && intent.leg === 'exit' && after > 0n) exitDueAt = at + policy.holdMs;
        pending = undefined;
        awaitingAccount = false;
        return { kind: 'account', intent, before: position, after };
      }
      case 'funding': {
        const effectiveAt = event.effectiveAt;
        if (!Number.isSafeInteger(effectiveAt) || effectiveAt <= 0 || effectiveAt > at || fundingTimes.has(effectiveAt) ||
            !/^-?\d{1,25}$/.test(event.rateQuoteLotsPerBaseLot)) throw new Error('Invalid or duplicated directional funding event.');
        if (inventory.some(row => row.at === effectiveAt)) throw new Error('A simulated fill and a Phoenix funding event share a timestamp. Settlement ordering is ambiguous.');
        fundingTimes.add(effectiveAt);
        let index = inventory.length - 1;
        while (index >= 0 && inventory[index].at >= effectiveAt) index--;
        const held = inventory[index]?.position ?? 0n;
        return { kind: 'funding', position: held, payment: -held * BigInt(event.rateQuoteLotsPerBaseLot) };
      }
    }
  });

  return { ...loop, get position() { return journal.position; }, get nextArrivalAt() { return awaitingAccount ? Infinity : pending?.arrivalAt ?? Infinity; },
    get exitDueAt() { return exitDueAt; }, get pendingIntent() { return pending && { ...pending, terms: pending.terms && { ...pending.terms } }; } };
}
