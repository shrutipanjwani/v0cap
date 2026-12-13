import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { isAddress, type Signature } from '@solana/kit';
import Fastify, { type FastifyReply } from 'fastify';
import { openOrderJournal, sha256 } from '@market-reps/execution';
import { comparePilotQueues, readCalibrationBooks } from './maker-pilot-model.ts';
import { blindVersion } from './blind-maker.ts';
import { confirmPilotExpiry, readPilotExpiry } from './pilot-expiry.ts';
import { capturePhoenixAccountHistory, importPhoenixAccountHistory } from './phoenix-account-history.ts';
import { capturePhoenixTape } from '@market-reps/execution/phoenix/tape';
import type { PhoenixLiveFillFrame, TapeEvent } from '@market-reps/execution/phoenix/tape';
import { loadPhoenixLiveFills } from '@market-reps/execution/phoenix/tape';
import { makerPolicy } from '@market-reps/execution/phoenix';
import { reconcileMakerOrders } from './phoenix-order-reconciliation.ts';
import { PilotCheckFailed, openPilotDispatches, resolvePilotDispatch } from './pilot-dispatch.ts';
import type { PilotDispatch, PilotDispatchState } from './pilot-dispatch.ts';
import { nextMakerPilotQuotes, recordPilotCancelRequest, recordPilotObservation, recordPilotPlacement, recordPilotRejection } from './pilot-order-journal.ts';
import { createPilotVenue, getPilotBook, pilotLimits, verifyPilotApproval } from './phoenix-pilot-venue.ts';
import type { PilotIntent } from './phoenix-pilot-venue.ts';
import { pilotClose } from './pilot-close.ts';
import { estimatedTradingFee, pilotOrderPackets } from './phoenix-pilot-orders.ts';
import { document } from './replay-artifact.ts';

type Venue = Awaited<ReturnType<typeof createPilotVenue>>;
type Rules = Awaited<ReturnType<Venue['readRules']>>;
type Wire = Awaited<ReturnType<Venue['place']>>;
type MarketEntry = Awaited<ReturnType<typeof getPilotBook>>;
type Approval = Wire & { id: string; kind: 'place' | 'cancel'; expiresAt: number };
type Draft = { approval: Approval; startAt: number; lastValidSlot: string; rules: Rules; intents: PilotIntent[]; capture: string; blindLock?: string };
type Placement = Draft & { signature: Signature; submittedAt: number; entry: MarketEntry };
type Cancellation = { signature: Signature; submittedAt: number; orderSequenceNumbers: string[] };
type ApprovedCancellation = Cancellation & { approval: Approval };
type Report = ReturnType<typeof reconcileMakerOrders>;
type TraderFrame = Venue['traderEvents'] extends (signal: AbortSignal) => AsyncIterable<infer Frame> ? Frame : never;

if (process.argv[2] === 'promote') {
  const {runSelectedPilot} = await import('./sol-worker.ts');
  console.log(JSON.stringify(await runSelectedPilot(process.argv.slice(3)), null, 2));
  process.exit(0);
}
const [wallet, mode] = process.argv.slice(2);
if (!wallet || !isAddress(wallet) || (mode !== undefined && mode !== '--check' && mode !== '--next-round') || process.argv.length > 4) {
  throw new Error('Usage: npm run maker:pilot -- <dedicated-wallet-public-key> [--check | --next-round]');
}
const venue = await createPilotVenue(wallet);
if (mode === '--check') {
  try {
    const [account, rules] = await Promise.all([venue.reviewAccount(), venue.readRules()]);
    console.log(JSON.stringify({ status: 'ready-for-wallet-review', wallet, account, market: rules.marketPubkey, limits: pilotLimits }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Phoenix pilot preflight failed.');
    process.exitCode = 1;
  }
} else {
  await serve(venue, mode === '--next-round');
}

async function serve(venue: Venue, advance: boolean) {
  const walletRoot = resolve('.market-reps/maker/pilot-' + venue.wallet);
  await mkdir(walletRoot, { recursive: true, mode: 0o700 });
  const entries = await readdir(walletRoot, { withFileTypes: true });
  let round = entries.reduce((last, entry) => {
    const match = entry.isDirectory() && /^round-([1-9]\d*)$/.exec(entry.name);
    return match ? Math.max(last, Number(match[1])) : last;
  }, 1);
  let root = round === 1 ? walletRoot : join(walletRoot, 'round-' + round);
  if (advance) {
    const expired = await readPilotExpiry(root);
    const result = expired ? undefined : JSON.parse(await readFile(join(root, 'calibration.json'), 'utf8'));
    const prior = openOrderJournal(join(root, 'order-journal.sqlite'), 'SOL-PERP');
    try {
      const { orders, positionBaseLots } = prior.snapshot();
      const terminalPair = expired ? orders.length === 2 && orders.every(order => order.status === 'rejected') : result?.report?.orders?.length === 2;
      if (positionBaseLots !== '0' || !terminalPair || orders.length < 2 ||
          orders.some(order => !['cancelled', 'filled', 'rejected'].includes(order.status))) {
        throw new Error('Reconcile the prior round and close its inventory first.');
      }
      await venue.reviewAccount();
    } finally { prior.close(); }
    root = join(walletRoot, 'round-' + ++round);
    await mkdir(root, { mode: 0o700 });
  }
  const placementPath = join(root, 'placement.json');
  const cancellationPath = join(root, 'cancellation.json');
  const journalPath = join(root, 'account-events.ndjson');
  const orders = openOrderJournal(join(root, 'order-journal.sqlite'), 'SOL-PERP');
  const outbox = openPilotDispatches(join(root, 'approved-dispatches.sqlite'));
  const writeOnce = (path: string, value: unknown) => writeFile(path, document(value), { flag: 'wx', mode: 0o600, flush: true });
  async function readSaved<T>(path: string): Promise<T | undefined> {
    try { return JSON.parse(await readFile(path, 'utf8')) as T; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  const journal = (event: unknown) => appendFileSync(journalPath, document(event), { mode: 0o600, flush: true });

  let placementDispatch = outbox.get<Placement>('place');
  let cancellationDispatch = outbox.get<ApprovedCancellation>('cancel');
  let placement = placementDispatch?.data ?? await readSaved<Placement>(placementPath);
  let cancelled = cancellationDispatch?.data ?? await readSaved<Cancellation>(cancellationPath);
  let placementDelivery: PilotDispatchState | undefined;
  let cancellationDelivery: PilotDispatchState | undefined;
  if (placement) recordPilotPlacement(orders, placement.intents);
  if (cancelled) recordPilotCancelRequest(orders, cancelled);
  let prepared: Draft | undefined;
  let cancelDraft: { approval: Approval; sequences: string[] } | undefined;
  let working = false;
  let observation: { at: number; report: Report; issues: unknown[] } | undefined;
  let placementStatus: { slot: string; finalized: boolean; failed: boolean } | undefined;
  let cancelStatus: { slot: string; finalized: boolean; failed: boolean } | undefined;
  let detail = '';
  let calibration: ReturnType<typeof comparePilotQueues>[] = [];
  let settled = false;
  let stream: { id: string; startedAt: number; books: TapeEvent[]; frames: PhoenixLiveFillFrame[]; traderFrames: TraderFrame[]; active: boolean;
    traderReady: boolean; control: AbortController } | undefined;
  let monitor: Promise<void> | undefined;
  const stop = new AbortController();
  const app = Fastify({ bodyLimit: 4_096 });
  app.addHook('onRequest', async (request, reply) => {
    reply.headers({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    if (request.method === 'POST' && !['http://127.0.0.1:4173', 'http://localhost:4173'].includes(request.headers.origin ?? '')) {
      return reply.code(403).send({ error: 'Open the pilot from the local v0cap wallet page.' });
    }
  });
  app.addHook('onClose', async () => { stop.abort(); await monitor; orders.close(); outbox.close(); });

  function startTape() {
    if (stream?.active && Date.now() - stream.startedAt <= pilotLimits.maxApprovalMs) return stream;
    stream?.control.abort();
    const id = randomUUID();
    const directory = join(root, id);
    const state = { id, startedAt: Date.now(), books: [] as TapeEvent[], frames: [] as PhoenixLiveFillFrame[], traderFrames: [] as TraderFrame[],
      active: true, traderReady: false, control: new AbortController() };
    stream = state;
    const duration = pilotLimits.observationMs + pilotLimits.maxApprovalMs + 10_000;
    const signal = AbortSignal.any([stop.signal, state.control.signal, AbortSignal.timeout(duration)]);
    capturePhoenixTape(join(directory, 'book.ndjson'), duration,
      signal, true, join(directory, 'fills.ndjson'),
      { book: event => state.books.push(event), fills: frame => state.frames.push(frame) })
      .catch(() => journal({ kind: 'public-tape-unavailable', at: Date.now(), capture: id }))
      .finally(() => { state.active = false; });
    void (async () => {
      try {
        for await (const frame of venue.traderEvents(signal)) {
          if (frame.messageType === 'snapshot') state.traderReady = true;
          if (state.traderFrames.length < 10_000) state.traderFrames.push(frame);
          journal({ kind: 'trader-frame', capture: id, ...frame });
        }
      } catch {
        if (!signal.aborted) journal({ kind: 'trader-stream-gap', capture: id, at: Date.now() });
      } finally { state.traderReady = false; }
    })();
    return state;
  }

  function recordEvents(placed: Placement, rows: Report['orders'], observedAt: number) {
    recordPilotObservation(orders, rows, observedAt, cancelled);
    const liveFrames = stream?.id === placed.capture ? stream.traderFrames.filter(frame => frame.receivedAt >= placed.submittedAt) : [];
    for (const row of rows) {
      const seen = row.observed;
      function item(kind: string, key: string, details: unknown, receivedAt = observedAt, liveReceivedAt?: number) {
        const id = row.clientOrderId + ':' + kind + ':' + key;
        if (observedEvents.has(id)) return;
        journal({ kind, id, clientOrderId: row.clientOrderId, receivedAt: liveReceivedAt ?? receivedAt,
          source: liveReceivedAt === undefined ? 'phoenix-account-history-poll' : 'phoenix-trader-websocket', details });
        observedEvents.add(id);
      }
      const sequence = seen.orderSequenceNumber;
      const open = sequence && liveFrames.find(frame => frame.orders.some(order => order.orderSequenceNumber === sequence && order.change !== 'closed'));
      if (seen.acknowledgement) item('ack', seen.orderSequenceNumber!, {
        ...seen.acknowledgement, signature: placed.signature, venueAt: seen.acknowledgementVenueAt,
        acceptedBaseLots: seen.acceptedBaseLots, orderSequenceNumber: seen.orderSequenceNumber,
      }, observedAt, open ? open.receivedAt : undefined);
      for (const fill of seen.fills) {
        const live = liveFrames.find(frame => frame.fills.some(trade => trade.slot === fill.slot && trade.slotIndex === fill.slotIndex &&
          trade.instructionIndex === fill.instructionIndex && trade.eventIndex === fill.eventIndex && trade.signature === fill.signature));
        item('fill', [fill.slot, fill.slotIndex, fill.instructionIndex, fill.eventIndex].join(':'), fill, fill.receivedAt, live?.receivedAt);
      }
      if (seen.cancellationVenueAt !== null) {
        const closed = liveFrames.find(frame => frame.orders.some(order => order.orderSequenceNumber === sequence &&
          /^(cancelled|canceled)$/.test(order.status)));
        item('cancel', seen.orderSequenceNumber!, { venueAt: seen.cancellationVenueAt, releasedBaseLots: seen.releasedBaseLots,
          orderSequenceNumber: seen.orderSequenceNumber }, observedAt, closed?.receivedAt);
      }
    }
  }

  const priorJournal = await readFile(journalPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  const previousEvents = priorJournal.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const observedEvents = new Set<string>(previousEvents.map(event => event.id).filter(Boolean));

  let lastPlacementBlock = previousEvents.filter(event => event.kind === 'placement-blocked' && event.signature === placement?.signature).at(-1)?.reason as string | undefined;

  function recordedEntry(): MarketEntry | undefined {
    if (!stream?.active || !stream.traderReady) return;
    const book = stream.books.at(-1);
    const frame = stream.frames.at(-1);
    const subscription = stream.frames.filter(row => row.kind === 'ready' || row.kind === 'gap').at(-1);
    const now = Date.now();
    if (book?.kind !== 'book' || !book.bids.length || !book.asks.length || book.bids[0][0] >= book.asks[0][0] ||
        book.receivedAt > now || now - (book.transport === 'http' ? book.requestedAt : book.receivedAt) > makerPolicy.bookMaxAgeMs ||
        subscription?.kind !== 'ready' || !frame || frame.kind === 'end' || now - frame.receivedAt > makerPolicy.feedMaxIdleMs) return;
    return { book, receivedAt: book.receivedAt };
  }

  async function placementBook(deadline: number) {
    while (Date.now() < deadline) {
      if (recordedEntry()) {
        const slot = await venue.slot();
        const entry = recordedEntry();
        if (entry && Date.now() < deadline && BigInt(entry.book.slot) + 8n >= slot && BigInt(entry.book.slot) <= slot + 15n) {
          return { entry, slot };
        }
      }
      await sleep(150, undefined, { signal: stop.signal });
    }
    throw new PilotCheckFailed('No fresh two-sided Phoenix book aligned with the RPC slot and connected streams. Prepare fresh quotes.');
  }

  async function checkPlacement(draft: Draft, resume: boolean) {
    pilotOrderPackets(draft.intents, draft.rules, BigInt(draft.lastValidSlot));
    if (resume && !stream?.active) startTape();
    try { await venue.reviewAccount(); }
    catch (error) {
      if (error instanceof PilotCheckFailed) throw error;
      throw new PilotCheckFailed('Could not confirm wallet balance, margin and open orders with Phoenix.');
    }
    const { entry, slot } = await placementBook(Math.min(Date.now() + 3_000, draft.approval.expiresAt));
    if (Date.now() >= draft.approval.expiresAt || BigInt(draft.lastValidSlot) <= slot + 10n) throw new PilotCheckFailed('Pilot quote expired during final checks.');
    if (draft.intents.some(row => row.side === 'buy' ?
      BigInt(row.limitPriceQuoteLotsPerSol) >= BigInt(Math.round(entry.book.asks[0][0] * 1e6)) :
      BigInt(row.limitPriceQuoteLotsPerSol) <= BigInt(Math.round(entry.book.bids[0][0] * 1e6)))) {
      throw new PilotCheckFailed('The quote would cross the current book. Prepare two fresh post-only prices.');
    }
    return entry;
  }

  const sending = new Map<'place' | 'cancel', ReturnType<typeof resolvePilotDispatch>>();
  function deliver<T extends { approval: Approval }>(dispatch: PilotDispatch<T>, check: () => Promise<MarketEntry | void>) {
    const kind = dispatch.data.approval.kind;
    const current = sending.get(kind);
    if (current) return current;
    const pending = resolvePilotDispatch(dispatch, venue, async saved => {
      const { approval } = saved.data;
      if (stop.signal.aborted || saved.expiresAt !== approval.expiresAt || saved.lastValidBlockHeight !== approval.lastValidBlockHeight ||
        await verifyPilotApproval(approval, saved.signed) !== saved.signature) {
        throw new PilotCheckFailed('The saved pilot approval could not be verified.');
      }
      const entry = await check();
      stop.signal.throwIfAborted();
      if (entry) return (entry.book.transport === 'http' ? entry.book.requestedAt : entry.receivedAt) + makerPolicy.bookMaxAgeMs;
    }).then(result => {
      if (kind === 'place') {
        placementDelivery = result.state;
        if (result.reason && result.reason !== lastPlacementBlock) {
          journal({ kind: 'placement-blocked', at: Date.now(), signature: dispatch.signature, reason: result.reason });
          lastPlacementBlock = result.reason;
        }
      }
      else cancellationDelivery = result.state;
      return result;
    }).finally(() => sending.delete(kind));
    sending.set(kind, pending);
    return pending;
  }

  async function observe(placed: Placement) {
    const deadline = Math.max(Date.now() + 15_000, placed.submittedAt + pilotLimits.observationMs);
    while (!stop.signal.aborted && Date.now() < deadline) {
      try {
        const activePlacement = placementDispatch;
        const activeCancellation = cancellationDispatch;
        const [signatureStatus, cancellationStatus] = await Promise.all([
          activePlacement ? deliver(activePlacement, () => checkPlacement(placed, true)).then(result => result.observation) : venue.status(placed.signature),
          activeCancellation ? deliver(activeCancellation, venue.verifyNetwork).then(result => result.observation) : cancelled && venue.status(cancelled.signature),
        ]);
        if (signatureStatus) {
          const current = { slot: String(signatureStatus.slot), finalized: signatureStatus.confirmationStatus === 'finalized',
            failed: signatureStatus.err !== null };
          if (document(placementStatus ?? null) !== document(current)) journal({ kind: 'placement-status', at: Date.now(), ...current });
          placementStatus = current;
        }
        if (cancellationStatus) {
          const current = { slot: String(cancellationStatus.slot), finalized: cancellationStatus.confirmationStatus === 'finalized',
            failed: cancellationStatus.err !== null };
          if (document(cancelStatus ?? null) !== document(current)) journal({ kind: 'cancel-transaction-status', at: Date.now(), ...current });
          cancelStatus = current;
        }
        if (cancelled && (cancelStatus?.failed && cancelStatus.finalized || cancellationDelivery === 'blockhash-expired')) {
          recordPilotRejection(orders, Date.now(), cancelled);
        }
        if (placementStatus?.failed && placementStatus.finalized) {
          recordPilotRejection(orders, Date.now());
          detail = 'Placement failed onchain. No pilot orders rested.';
          return;
        }
        if (!signatureStatus && placementDelivery === 'blockhash-expired' && activePlacement) {
          const expiry = await confirmPilotExpiry(root, venue, activePlacement.lastValidBlockHeight);
          recordPilotRejection(orders, expiry.recording.scope.endAt);
          settled = true;
          detail = 'Placement expired. Phoenix verified flat with no matching orders. Excluded from fill accuracy.';
          return;
        }
        if (placementStatus && !placementStatus.failed) {
          const endAt = Date.now();
          const lifecycle = [...placed.intents, ...placed.intents.map(row =>
            ({ kind: 'paper-ended' as const, at: endAt, clientOrderId: row.clientOrderId, reason: 'pilot-observation' }))];
          const scope = { market: placed.rules.marketPubkey, baseLotsDecimals: placed.rules.baseLotsDecimals, startAt: placed.startAt,
            endAt, inputSha256: sha256(document(placed.entry)), quoteLifecycleSha256: sha256(document(placed.intents)) };
          const recording = await capturePhoenixAccountHistory(scope, { trader: venue.trader, traderPdaIndex: 0, subaccountIndex: 0 });
          const imported = importPhoenixAccountHistory(recording, scope, lifecycle);
          const report = reconcileMakerOrders(lifecycle, imported.evidence);
          if (report.orders.some(row => row.observed.acknowledgement && String(row.observed.acknowledgement.slot) !== placementStatus!.slot)) {
            throw new Error('Phoenix acknowledgment slot disagrees with the approved transaction.');
          }
          const at = Date.now();
          recordEvents(placed, report.orders, at);
          observation = { at, report, issues: imported.history.issues };
          const complete = report.orders.every(row => row.observed.status === 'cancelled' || row.observed.status === 'filled');
          if (complete && placementStatus.finalized && (!cancelled || cancelStatus?.finalized || cancellationDelivery === 'blockhash-expired')) {
            const net = BigInt(report.summary.matchedFillInventoryChangeBaseLots ?? '0');
            const cap = BigInt(pilotLimits.maxInventoryBaseLots);
            const makerNet = placed.intents.reduce((total, intent) => {
              const filled = BigInt(orders.order(intent.clientOrderId)?.filledBaseLots ?? '0');
              return total + (intent.side === 'buy' ? filled : -filled);
            }, 0n);
            if (net !== makerNet || net < -cap || net > cap) throw new Error('Matched maker fills disagree with the journal or exceed the pilot cap.');
            const frames = stream?.id === placed.capture ? stream.frames :
              (await loadPhoenixLiveFills(join(root, placed.capture, 'fills.ndjson')).catch(() => undefined))?.frames ?? [];
            const books = stream?.id === placed.capture ? stream.books :
              await readCalibrationBooks(join(root, placed.capture, 'book.ndjson')).catch(() => []);
            const accountFrames: TraderFrame[] = stream?.id === placed.capture ? stream.traderFrames :
              previousEvents.filter(row => row.kind === 'trader-frame' && row.capture === placed.capture);
            calibration = report.orders.map(row => {
              const seen = row.observed;
              const ackSlot = seen.acknowledgement!.slot;
              const receipt = accountFrames.find(frame => Number(frame.slot) === ackSlot &&
                frame.orders.some(order => order.orderSequenceNumber === seen.orderSequenceNumber && order.change !== 'closed'));
              return comparePilotQueues(row, placed.rules, books, frames, { openAt: seen.acknowledgementVenueAt!,
                ackSlot, ackReceivedAt: receipt?.receivedAt ?? null, closeAt: (seen.cancellationVenueAt ?? seen.fills.at(-1)?.venueAt)!,
                actualLots: seen.filledBaseLots, firstVenueFillAt: seen.fills[0]?.venueAt ?? null });
            });
            const lastClose = Math.max(...report.orders.map(row => row.observed.cancellationVenueAt ?? row.observed.fills.at(-1)?.venueAt ?? 0));
            if (at >= lastClose + 5_000) {
              const historySha256 = sha256(document(recording));
              const historyFile = 'account-history-' + historySha256 + '.json';
              await writeOnce(join(root, historyFile), recording).catch((error: NodeJS.ErrnoException) => {
                if (error.code !== 'EEXIST') throw error;
              });
              await writeOnce(join(root, 'calibration.json'), { at, venue: 'Phoenix', market: 'SOL-PERP', limits: pilotLimits,
                placementSignature: placed.signature, cancelSignature: cancelled?.signature ?? null, historyFile, historySha256, report, calibration });
              settled = true;
              if (!placed.blindLock) stream?.control.abort();
              detail = 'Both orders reconciled. Check the ending SOL-PERP inventory.';
              return;
            }
          }
          detail = observation.issues.length ? 'Phoenix is still reconciling account history.' : 'Recording Phoenix account history.';
        }
      } catch (error) {
        detail = error instanceof Error ? error.message : 'Phoenix observation is temporarily unavailable.';
        journal({ kind: 'observation-gap', at: Date.now(), detail });
      }
      await sleep(3_000, undefined, { signal: stop.signal }).catch(() => {});
    }
    if (!stop.signal.aborted) detail = 'Observation window ended with incomplete evidence. Check the wallet and Phoenix orders before trading again.';
  }

  function startMonitor(placed: Placement) {
    monitor ??= observe(placed).finally(() => { monitor = undefined; });
  }

  const savedResult = await readSaved<{ at: number; report: Report; calibration: typeof calibration }>(join(root, 'calibration.json'));
  const expiry = await readPilotExpiry(root);
  if (expiry) {
    if (savedResult) throw new Error('Conflicting terminal evidence for this placement.');
    recordPilotRejection(orders, expiry.recording.scope.endAt);
    settled = true;
    placementDelivery = 'blockhash-expired';
    detail = 'Placement expired. Phoenix verified flat with no matching orders. Excluded from fill accuracy.';
  }
  if (savedResult) {
    recordPilotObservation(orders, savedResult.report.orders, savedResult.at, cancelled);
    observation = { at: savedResult.at, report: savedResult.report, issues: [] };
    calibration = savedResult.calibration;
    settled = true;
    detail = 'Both orders reconciled. Check the ending SOL-PERP inventory.';
  }

  function makerOrdersTerminal() {
    return Boolean(placement?.intents.length === 2 && placement.intents.every(intent =>
      intent.requestedBaseLots === '1' && ['filled', 'cancelled'].includes(orders.order(intent.clientOrderId)?.status ?? '')) &&
      (settled || (placementStatus?.finalized && !placementStatus.failed &&
        (!cancelled || cancelStatus?.finalized || cancellationDelivery === 'blockhash-expired'))));
  }
  const close = pilotClose(venue, orders, outbox, makerOrdersTerminal, stop.signal);
  const closeTimer = setInterval(() => { void close.poll(); }, 2_000);
  app.addHook('preClose', async () => { clearInterval(closeTimer); stop.abort(); await close.poll(); });
  app.get('/api/maker-pilot', async () => ({ wallet: venue.wallet, trader: venue.trader, round, limits: pilotLimits, placementStatus, cancelStatus,
    placementDelivery, lastPlacementBlock, cancellationDelivery,
    placementSignature: placement?.signature, cancelSignature: cancelled?.signature, lastValidSlot: placement?.lastValidSlot,
    prepared: prepared && { intents: prepared.intents, lastValidSlot: prepared.lastValidSlot }, observation, calibration, settled, detail,
    orderJournal: orders.snapshot(), ...close.state(),
    canCancel: !settled && !cancelled && Boolean(placement && observation?.report.orders.some(row => row.observed.status === 'open')) }));
  const guarded = (operation: () => Promise<unknown>) => async (_request: unknown, reply: FastifyReply) => {
    if (working) return reply.code(409).send({ error: 'A pilot action is already in progress.' });
    working = true;
    try { return await operation(); }
    catch (error) { return reply.code(409).send({ error: error instanceof Error ? error.message : 'Pilot action failed.' }); }
    finally { working = false; }
  };

  app.post('/api/maker-pilot/prepare-close', guarded(() => close.prepare()));
  app.post('/api/maker-pilot/prepare', guarded(async () => {
    if (placement) throw new Error('This wallet already has a pilot journal.');
    prepared = undefined;
    const account = await venue.reviewAccount();
    const rules = await venue.readRules();
    const tape = startTape();
    const { entry: live, slot } = await placementBook(Date.now() + 8_000);
    const tick = BigInt(rules.tickSize) * 10n ** BigInt(rules.baseLotsDecimals);
    const intents = nextMakerPilotQuotes(orders, live.book, tick, tape.id, live.receivedAt);
    const lastValidSlot = slot + BigInt(pilotLimits.orderLifetimeSlots);
    const wire = await venue.place(intents, rules, lastValidSlot);
    const approval: Approval = { id: sha256(document(wire)), kind: 'place', expiresAt: live.receivedAt + pilotLimits.maxApprovalMs, ...wire };
    prepared = { approval, intents, lastValidSlot: String(lastValidSlot), rules, capture: tape.id, startAt: live.receivedAt, blindLock: await blindVersion() };
    journal({ kind: 'prepared', at: Date.now(), intents, lastValidSlot: String(lastValidSlot), approvalId: approval.id,
      policy: makerPolicy.version, limits: pilotLimits, book: live.book });
    const prices = intents.map(order => order.limitPriceQuoteLotsPerSol);
    return { approval, intents, lastValidSlot: String(lastValidSlot),
      makerFeeUsd: Math.max(...prices.map(price => estimatedTradingFee(price, rules.makerFee * account.makerMultiplier, rules))),
      closeFeeUsd: Math.max(...prices.map(price => estimatedTradingFee(price, rules.takerFee * account.takerMultiplier, rules))) };
  }));

  app.post('/api/maker-pilot/prepare-cancel', guarded(async () => {
    if (!placement || !observation || settled || cancelled) throw new Error('There is no acknowledged pilot quote to cancel.');
    await venue.verifyNetwork();
    const tick = BigInt(placement.rules.tickSize) * 10n ** BigInt(placement.rules.baseLotsDecimals);
    const orders = observation.report.orders.flatMap(row => row.observed.status === 'open' && row.observed.orderSequenceNumber ?
      [{ priceInTicks: String(BigInt(row.limitPriceQuoteLotsPerSol) / tick), orderSequenceNumber: row.observed.orderSequenceNumber }] : []);
    const wire = await venue.cancel(orders);
    const approval: Approval = { id: sha256(document(wire)), kind: 'cancel', expiresAt: Date.now() + pilotLimits.maxApprovalMs, ...wire };
    cancelDraft = { approval, sequences: orders.map(order => order.orderSequenceNumber) };
    return { approval, sequences: cancelDraft.sequences };
  }));

  app.post<{ Body: { approvalId: string; signed: string } }>('/api/maker-pilot/submit', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['approvalId', 'signed'], properties: {
      approvalId: { type: 'string', pattern: '^[0-9a-f]{64}$' }, signed: { type: 'string', pattern: '^[A-Za-z0-9+/]+=*$', maxLength: 2_000 },
    } } },
  }, async (request, reply) => guarded(async () => {
    if (close.matches(request.body.approvalId)) return close.submit(request.body.approvalId, request.body.signed);
    const target = placement ? cancelDraft : prepared;
    if (!target || request.body.approvalId !== target.approval.id || Date.now() >= target.approval.expiresAt ||
        (placement && (settled || cancelled))) throw new Error('This review expired or was already submitted.');
    const { approval } = target;
    const signature = await verifyPilotApproval(approval, request.body.signed);
    const envelope = { signature, signed: request.body.signed, expiresAt: approval.expiresAt, lastValidBlockHeight: approval.lastValidBlockHeight };
    try {
      if (approval.kind === 'place') {
        if (!prepared || placement) throw new Error('Placement is unavailable.');
        const entry = await checkPlacement(prepared, false);
        const data = { ...prepared, signature, entry, submittedAt: Date.now() };
        const dispatch = { ...envelope, data };
        outbox.stage('place', dispatch);
        placement = data;
        placementDispatch = dispatch;
        recordPilotPlacement(orders, data.intents);
        journal({ kind: 'placement-approved', at: data.submittedAt, signature, clientOrderIds: data.intents.map(row => row.clientOrderId) });
        const result = await deliver(dispatch, () => checkPlacement(data, false));
        return { signature, submitted: result.state === 'rpc-accepted' || result.state === 'observed', delivery: result.state };
      }
      if (!cancelDraft || cancelled || !placement) throw new Error('Cancellation is unavailable.');
      await venue.verifyNetwork();
      if (Date.now() >= approval.expiresAt) throw new Error('Prepare a fresh cancellation.');
      const data = { approval, signature, submittedAt: Date.now(), orderSequenceNumbers: cancelDraft.sequences };
      const dispatch = { ...envelope, data };
      outbox.stage('cancel', dispatch);
      cancelled = data;
      cancellationDispatch = dispatch;
      recordPilotCancelRequest(orders, data);
      journal({ kind: 'cancel-requested', at: data.submittedAt, signature, orderSequenceNumbers: data.orderSequenceNumbers });
      const result = await deliver(dispatch, venue.verifyNetwork);
      return { signature, submitted: result.state === 'rpc-accepted' || result.state === 'observed', delivery: result.state };
    } finally {
      if (placement && !settled) startMonitor(placement);
    }
  })(request, reply));

  await app.listen({ host: '127.0.0.1', port: 8081 });
  if (placement && !settled) startMonitor(placement);
  process.once('SIGINT', () => void app.close());
  process.once('SIGTERM', () => void app.close());
  console.log('Phoenix pilot ready at http://127.0.0.1:8081 for ' + venue.wallet);
}
