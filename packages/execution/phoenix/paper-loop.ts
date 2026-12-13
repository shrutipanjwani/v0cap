import { document, ndjson } from '../artifacts.ts';
import { createOrderedLoop } from '../event-loop.ts';
import type { EventPacket } from '../event-loop.ts';
import { sha256 } from '../order-evidence.ts';
import type { QuoteLifecycleEvent } from '../order-evidence.ts';
import type { MakerDecisionFn } from './maker-program.ts';
import { makerPolicy } from './maker-policy.ts';
import { createMakerShadow, parseMakerEvent } from './maker-runtime.ts';
import type { MakerEvent } from './maker-runtime.ts';
import { validatePhoenixReplayRules } from './rules.ts';
import type { PhoenixReplayRules } from './rules.ts';

export const paperStreamProtocol = 'v0cap-phoenix-paper-stream-v1';
const budget = { quoteUsd: 100, inventoryUsd: 300 };
type AccountEvent = Exclude<QuoteLifecycleEvent, { kind: 'intent' }>;
type IgnoredVenueAccount = { kind: 'account'; source: 'phoenix'; state: 'snapshot' | 'delta'; slot: number; digest: string };
type FundingEvent = { kind: 'funding'; effectiveAt: number; rateQuoteLotsPerBaseLot: string; markPriceUsd: string; hourlyRatePercent: string };
export type PaperEvent = { kind: 'market'; update: MakerEvent } | FundingEvent |
  { kind: 'funding-gap'; reason: string } | { kind: 'account'; source: 'paper'; update: AccountEvent } | IgnoredVenueAccount;
export type PaperPacket = EventPacket<PaperEvent>;
export type PaperStreamLock = { protocol: typeof paperStreamProtocol; rules: PhoenixReplayRules; lockedAt: number;
  policy: typeof makerPolicy; budget: typeof budget };

export function lockPaperStream(rules: PhoenixReplayRules, lockedAt: number): PaperStreamLock {
  return { protocol: paperStreamProtocol, rules, lockedAt, policy: makerPolicy, budget };
}

export function startPaperStream(lock: PaperStreamLock, frozenDecision?: MakerDecisionFn) {
  validatePhoenixReplayRules(lock.rules);
  if (!Number.isSafeInteger(lock.lockedAt) || lock.lockedAt < lock.rules.capturedAt ||
      document(lockPaperStream(lock.rules, lock.lockedAt)) !== document(lock)) throw new Error('Invalid Phoenix paper stream lock.');
  const lockSha256 = sha256(document(lock));
  const maker = createMakerShadow(lock.rules, lockSha256, lock.policy, { budget: lock.budget, gapsBeforeTimers: true, frozenDecision });
  const accounts: PaperPacket[] = [];
  const settlements = new Map<number, FundingEvent & { receivedAt: number }>();
  const orders = new Map<string, 'buy' | 'sell'>();
  const inventory: { at: number; change: bigint }[] = [];
  const expectedAccounts: AccountEvent[] = [];
  let lifecycleCursor = 0;
  let accountPacketAt = 0;
  let endedAt: number | undefined;
  let publicFills = 0;
  let bookUpdates = 0;
  let sawFillReady = false;
  let timers = 0;
  let fundingGaps = 0;
  let venueAccounts = 0;

  const loop = createOrderedLoop<PaperEvent, readonly AccountEvent[]>(lock.lockedAt, packet => {
    const { event, receivedAt } = packet;
    if (!event || (expectedAccounts.length > 0 && !(event.kind === 'account' && event.source === 'paper'))) {
      throw new Error('Paper order events are missing after the market packet.');
    }
    if (event.kind === 'account' && event.source === 'paper') {
      const expected = expectedAccounts.shift();
      if (!expected || receivedAt !== accountPacketAt || document(expected) !== document(event.update)) {
        throw new Error('Paper account event did not match the simulator.');
      }
      accounts.push(packet);
      if (event.update.kind === 'paper-fill') {
        const change = BigInt(event.update.filledBaseLots);
        const side = orders.get(event.update.clientOrderId);
        if (!side) throw new Error('Paper fill has no matching order intent.');
        inventory.push({ at: event.update.at, change: side === 'buy' ? change : -change });
      }
      return [];
    }
    if (endedAt !== undefined) throw new Error('Unexpected packet after the end of the paper stream.');
    switch (event.kind) {
      case 'account':
        if (event.source !== 'phoenix' || !Number.isSafeInteger(event.slot) || event.slot <= 0 ||
            !['snapshot', 'delta'].includes(event.state) || !/^[a-f0-9]{64}$/.test(event.digest)) throw new Error('Invalid Phoenix account observation.');
        accounts.push(packet);
        venueAccounts++;
        return [];
      case 'funding-gap':
        if (typeof event.reason !== 'string' || !event.reason || event.reason.length > 200) throw new Error('Invalid funding gap.');
        fundingGaps++;
        return [];
      case 'funding': {
        const previous = settlements.get(event.effectiveAt);
        if (previous || !Number.isSafeInteger(event.effectiveAt) || event.effectiveAt <= 0 || event.effectiveAt > receivedAt ||
            !/^-?\d{1,25}$/.test(event.rateQuoteLotsPerBaseLot) || !/^\d+(\.\d+)?$/.test(event.markPriceUsd) ||
            !/^-?\d+(\.\d+)?$/.test(event.hourlyRatePercent)) throw new Error('Repeated or invalid Phoenix funding observation.');
        settlements.set(event.effectiveAt, { ...event, receivedAt });
        return [];
      }
      case 'market': {
        const update = parseMakerEvent(JSON.stringify(event.update));
        if (update.at !== receivedAt) throw new Error('The Phoenix market event clock does not match its stream packet.');
        maker.ingest(update);
        if (update.kind === 'book') bookUpdates++;
        if (update.kind === 'fills') publicFills += update.fills.length;
        if (update.kind === 'ready') sawFillReady = true;
        if (update.kind === 'timer') timers++;
        if (update.kind === 'end') endedAt = receivedAt;
        const delta = maker.lifecycleSince(lifecycleCursor);
        lifecycleCursor += delta.length;
        for (const row of delta) {
          if (row.kind === 'intent') orders.set(row.clientOrderId, row.side);
          else expectedAccounts.push(row);
        }
        if (expectedAccounts.length) accountPacketAt = receivedAt;
        return [...expectedAccounts];
      }
      default: throw new Error('Unknown Phoenix paper event.');
    }
  });

  function finish(inputSha256: string) {
    if (endedAt === undefined || expectedAccounts.length || !bookUpdates || !sawFillReady || !timers) {
      throw new Error('Paper stream has incomplete book, fills, timer or account evidence.');
    }
    const result = maker.finish();
    if (inventory.reduce((sum, row) => sum + row.change, 0n) !== BigInt(result.stats.endingInventoryBaseLots)) {
      throw new Error('Paper account fills do not reconcile with strategy inventory.');
    }
    const { baseLotsPerSol: baseLotsPerUnit, ...makerStats } = result.stats;
    const decisions = ndjson(result.decisions);
    const intents = ndjson(result.lifecycle.filter(row => row.kind === 'intent'));
    const accountEvents = ndjson(accounts);
    const funding = ndjson([...settlements.values()].sort((a, b) => a.effectiveAt - b.effectiveAt).map(settlement => {
      const insideRun = settlement.effectiveAt >= lock.lockedAt && settlement.effectiveAt <= endedAt!;
      const ambiguous = inventory.some(row => row.at === settlement.effectiveAt);
      const position = inventory.reduce((sum, row) => row.at < settlement.effectiveAt ? sum + row.change : sum, 0n);
      return { ...settlement, status: !insideRun ? 'before-run' : ambiguous ? 'ambiguous-ordering' : 'applied',
        positionBaseLots: insideRun && !ambiguous ? String(position) : null,
        paymentQuoteLots: insideRun && !ambiguous ? String(-position * BigInt(settlement.rateQuoteLotsPerBaseLot)) : null };
    }));
    return { decisions, intents, accountEvents, funding, receipt: {
      protocol: paperStreamProtocol, market: lock.rules.symbol + '-PERP', mode: 'paper', lockSha256, inputSha256,
      decisionSha256: sha256(decisions), intentSha256: sha256(intents), accountSha256: sha256(accountEvents), fundingSha256: sha256(funding),
      bookUpdates, publicFills, timers, venueAccounts, paperAccountEvents: accounts.length - venueAccounts,
      fundingObservations: settlements.size, fundingGaps, baseLotsPerUnit, ...makerStats,
    } };
  }

  return { ...loop, finish };
}
