import { type Signature } from '@solana/kit';
import { clientOrderId, document, sha256, type OrderJournal } from '@market-reps/execution';
import { pilotLimits } from '@market-reps/execution/phoenix';
import { getPilotBook, verifyPilotApproval, type createPilotVenue } from './phoenix-pilot-venue.ts';
import { estimatedTradingFee, pilotClosePacket, pilotMarketUnits } from './phoenix-pilot-orders.ts';
import { resolvePilotDispatch, type openPilotDispatches, type PilotDispatch } from './pilot-dispatch.ts';

type Venue = Awaited<ReturnType<typeof createPilotVenue>>;
type Terms = { clientOrderId: string; position: string; side: 'buy' | 'sell'; price: string; lastValidSlot: string; estimatedFeeUsd: number };
type Approval = Awaited<ReturnType<Venue['close']>> & { id: string; kind: 'close'; expiresAt: number };
type Draft = { approval: Approval; close: Terms };
type Approved = Draft & { submittedAt: number };

export function recordCloseIntent(journal: OrderJournal, terms: Terms, receivedAt: number) {
  const orderId = terms.clientOrderId;
  journal.append([{ kind: 'intent', eventId: orderId + ':intent', orderId, receivedAt, side: terms.side,
    requestedBaseLots: '1', limitPriceQuoteLotsPerUnit: terms.price }]);
}

export function recordFinalClose(journal: OrderJournal, id: string, signature: string, verifiedPosition: string, at: number) {
  if (verifiedPosition !== '0') throw new Error('Close is awaiting verified flat Phoenix inventory.');
  const order = journal.order(id);
  if (!order || order.requestedBaseLots !== '1' || (order.status !== 'filled' && journal.position !== (order.side === 'sell' ? 1n : -1n))) {
    throw new Error('Close evidence disagrees with the journaled one-lot exposure.');
  }
  const identity = { orderId: id, receivedAt: at };
  journal.append([{ ...identity, kind: 'ack', eventId: id + ':ack', acceptedBaseLots: '1' },
    { ...identity, kind: 'fill', eventId: id + ':fill:' + signature, filledBaseLots: '1' }]);
}

export function pilotClose(venue: Venue, journal: OrderJournal, outbox: ReturnType<typeof openPilotDispatches>,
  makerReady: () => boolean, signal: AbortSignal, readBook = getPilotBook) {
  let attempt = 1;
  let active: PilotDispatch<Approved> | undefined;
  let draft: Draft | undefined;
  let status = '';
  let lastSignature: string | undefined;
  let polling: Promise<void> | undefined;
  const key = () => `close:${attempt}` as const;
  function restore() {
    while ((active = outbox.get<Approved>(key()))) {
      const data = active.data;
      lastSignature = active.signature;
      recordCloseIntent(journal, data.close, data.submittedAt);
      const state = journal.order(data.close.clientOrderId)?.status;
      if (state === 'filled') { status = 'Finalized close · Phoenix verified flat'; active = undefined; return; }
      if (state !== 'rejected') break;
      attempt++;
    }
  }
  restore();

  function canClose() {
    return makerReady() && !active && (journal.position === 1n || journal.position === -1n);
  }
  async function verifyPosition(terms: Terms) {
    if (!makerReady() || journal.position !== BigInt(terms.position)) throw new Error('Pilot inventory changed. Refresh the close review.');
    await venue.reviewAccount(BigInt(terms.position), 0n, 1n);
    if (await venue.slot() >= BigInt(terms.lastValidSlot)) throw new Error('Close slot expired.');
  }
  async function reconcile() {
    const dispatch = active;
    if (!dispatch || signal.aborted) return;
    const { approval, close } = dispatch.data;
    const result = await resolvePilotDispatch(dispatch, venue, async () => {
      if (approval.expiresAt !== dispatch.expiresAt || approval.lastValidBlockHeight !== dispatch.lastValidBlockHeight ||
          await verifyPilotApproval(approval, dispatch.signed) !== dispatch.signature) throw new Error('Close approval mismatch.');
      await verifyPosition(close);
      signal.throwIfAborted();
    });
    status = 'Close delivery · ' + result.state;
    const final = result.observation?.confirmationStatus === 'finalized' ? result.observation : undefined;
    const expired = result.state === 'blockhash-expired' && await venue.finalBlockHeight() > BigInt(dispatch.lastValidBlockHeight) &&
      !(await venue.status(dispatch.signature));
    if (expired || final?.err) {
      journal.append([{ kind: 'rejected', orderId: close.clientOrderId, eventId: close.clientOrderId + ':rejected', receivedAt: Date.now() }]);
      active = undefined;
      attempt++;
      status = 'Close unfilled · review a fresh price';
    } else if (final) {
      const account = await venue.reviewAccount(0n, final.slot, 0n);
      recordFinalClose(journal, close.clientOrderId, dispatch.signature, account.positionBaseLots, Date.now());
      active = undefined;
      status = 'Finalized close · Phoenix verified flat';
    }
  }
  function poll() {
    return polling ??= reconcile().catch(error => { status = error instanceof Error ? error.message : 'Checking close evidence.'; })
      .finally(() => { polling = undefined; });
  }

  return {
    poll,
    state() { return { canClose: canClose(), closeStatus: status, closeSignature: lastSignature }; },
    async prepare() {
      draft = undefined;
      if (!canClose()) throw new Error('Close requires exactly one reconciled pilot lot and both maker quotes terminal.');
      const position = journal.position;
      const account = await venue.reviewAccount(position, 0n, 1n);
      const [rules, slot, live] = await Promise.all([venue.readRules(), venue.slot(), readBook()]);
      if (BigInt(live.book.slot) + 8n < slot || BigInt(live.book.slot) > slot + 15n) throw new Error('Close book and RPC disagree on slot.');
      const { tick } = pilotMarketUnits(rules);
      const side = position > 0n ? 'sell' : 'buy';
      const id = clientOrderId(venue.trader + ':close:' + attempt, live.receivedAt, live.book.slot, side);
      const expiry = slot + BigInt(pilotLimits.orderLifetimeSlots);
      const packet = pilotClosePacket(position, rules, live.book.bids[0][0], live.book.asks[0][0], expiry, BigInt(id));
      const price = String(packet.priceInTicks! * tick);
      const wire = await venue.close(packet);
      const close: Terms = { clientOrderId: id, side, position: String(position), price, lastValidSlot: String(expiry),
        estimatedFeeUsd: estimatedTradingFee(price, rules.takerFee * account.takerMultiplier, rules) };
      const approval: Approval = { ...wire, id: sha256(document(wire)), kind: 'close', expiresAt: live.receivedAt + pilotLimits.maxApprovalMs };
      draft = { approval, close };
      return draft;
    },
    matches(id: string) { return draft?.approval.id === id; },
    async submit(id: string, signed: string) {
      if (!draft || draft.approval.id !== id || !canClose()) throw new Error('Close review is unavailable.');
      const { approval, close } = draft;
      if (Date.now() >= approval.expiresAt) throw new Error('Close review expired.');
      const signature: Signature = await verifyPilotApproval(approval, signed);
      await verifyPosition(close);
      if (Date.now() >= approval.expiresAt) throw new Error('Close review expired.');
      const submittedAt = Date.now();
      const dispatch = { signed, signature, expiresAt: approval.expiresAt, lastValidBlockHeight: approval.lastValidBlockHeight,
        data: { approval, close, submittedAt } };
      outbox.stage(key(), dispatch);
      active = dispatch;
      lastSignature = signature;
      draft = undefined;
      recordCloseIntent(journal, close, submittedAt);
      await poll();
      return { signature, submitted: status.includes('rpc-accepted') || status.includes('observed') || status.startsWith('Finalized') };
    }
  };
}
