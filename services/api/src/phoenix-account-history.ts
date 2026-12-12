import { QUOTE_LOTS_PER_USD } from '@ellipsis-labs/rise';
import { isAddress } from '@solana/kit';
import { setTimeout as delay } from 'node:timers/promises';
import type { QuoteLifecycleEvent } from '@market-reps/execution';
import { accountProtocol, parseAccountEvidence } from './phoenix-order-reconciliation.ts';

const protocol = 'v0cap-phoenix-account-history-v1';
const origin = 'https://perp-api.phoenix.trade';
const maxPages = 30;
const pageSize = 250;
type Bindings = { market: string; inputSha256: string; quoteLifecycleSha256: string };
type TapeScope = Bindings & { startAt: number; endAt: number; baseLotsDecimals: number };
type Account = { trader: string; traderPdaIndex: number; subaccountIndex: number };
type HistoryScope = TapeScope & Account;
type Page = { cursor: string | null; receivedAt: number; body: string };
type Recording = { protocol: string; scope: HistoryScope; orders: Page[]; trades: Page[] };
type Row = Record<string, unknown>;
type Intent = Extract<QuoteLifecycleEvent, { kind: 'intent' }>;

function object(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Phoenix account history object.');
  return value as Row;
}

function index(value: unknown, name: string, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error('Invalid Phoenix ' + name + '.');
  }
  return value;
}

function timestamp(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*Z$/.test(value)) throw new Error('Invalid Phoenix event timestamp.');
  return index(Date.parse(value), 'event timestamp', 1);
}

function accountScope({ trader, traderPdaIndex, subaccountIndex }: Account) {
  if (typeof trader !== 'string' || !isAddress(trader)) throw new Error('Supply a public Phoenix trader account PDA.');
  index(traderPdaIndex, 'PDA index', 0, 255);
  index(subaccountIndex, 'subaccount index', 0, 255);
  return { trader, traderPdaIndex, subaccountIndex };
}

function pageBody(body: string) {
  if (typeof body !== 'string') throw new Error('Missing Phoenix history response.');
  const decoded = object(JSON.parse(body, (key, value: unknown, context?: { source: string }) => {
    if (key !== 'orderSequenceNumber' || typeof value !== 'number') return value;
    if (!context) throw new Error('This Node version cannot decode Phoenix order IDs losslessly.');
    return context.source;
  }));
  if (!Array.isArray(decoded.data) || typeof decoded.hasMore !== 'boolean' ||
      (decoded.nextCursor != null && (typeof decoded.nextCursor !== 'string' || !decoded.nextCursor)) ||
      (decoded.hasMore && (!decoded.nextCursor || !decoded.data.length))) throw new Error('Invalid Phoenix history pagination.');
  return { rows: decoded.data.map(object), next: decoded.hasMore ? decoded.nextCursor as string : null };
}

function pastWindow(rows: Row[], scope: TapeScope, kind: 'orders' | 'trades') {
  const start = Math.floor(scope.startAt / 1000) * 1000;
  return rows.length > 0 && rows.every(row => {
    if (kind === 'trades') return timestamp(row.timestamp) < start;
    const sortTime = typeof row.sortKey === 'string' && /^ohp1:(\d+):/.exec(row.sortKey);
    if (!sortTime) return false;
    return BigInt(sortTime[1]) < BigInt(start) * 1000n;
  });
}

async function historyPage(url: string, endpoint: string) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(12_000) });
    if (response.ok) return response.text();
    await response.body?.cancel();
    const retry = response.headers.get('retry-after');
    const wait = retry === null ? 3000 : /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
    if (response.status !== 429 || attempt >= 2 || !Number.isFinite(wait) || wait > 10_000) {
      throw new Error('Phoenix ' + endpoint + ' returned HTTP ' + response.status + '.');
    }
    await delay(Math.max(1000, wait));
  }
}

export async function capturePhoenixAccountHistory(tape: TapeScope, account: Account): Promise<Recording> {
  const scope = { ...tape, ...accountScope(account) };
  async function capture(endpoint: 'orders_v2' | 'trades_v2') {
    const pages: Page[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    for (let i = 0; i < maxPages; i++) {
      const query = new URLSearchParams({ market_symbol: 'SOL', limit: String(pageSize) });
      if (endpoint === 'trades_v2') {
        query.set('trader_pda_index', String(scope.traderPdaIndex));
        query.set('subaccount_index', String(scope.subaccountIndex));
      }
      if (cursor) query.set('cursor', cursor);
      const body = await historyPage(origin + '/v1/traders/' + scope.trader + '/' + endpoint + '?' + query, endpoint);
      pages.push({ cursor, receivedAt: Date.now(), body });
      const { rows, next } = pageBody(body);
      if (!next || pastWindow(rows, scope, endpoint === 'orders_v2' ? 'orders' : 'trades')) return pages;
      if (seen.has(next)) throw new Error('Phoenix returned a repeating account history cursor.');
      seen.add(next);
      cursor = next;
    }
    throw new Error('Phoenix account history exceeded the page limit before covering the maker tape.');
  }
  const orders = await capture('orders_v2');
  const trades = await capture('trades_v2');
  return { protocol, scope, orders, trades };
}

function recordedRows(pages: Page[], scope: TapeScope, kind: 'orders' | 'trades') {
  if (!Array.isArray(pages) || pages.length < 1 || pages.length > maxPages) throw new Error('Missing Phoenix history pages.');
  let next: string | null = null;
  const seen = new Set<string>();
  const result = pages.flatMap((page, i) => {
    if (!page || page.cursor !== next || (i && (!next || seen.has(next)))) throw new Error('Broken Phoenix account history cursor chain.');
    if (next) seen.add(next);
    index(page.receivedAt, 'history receipt time', scope.endAt);
    const decoded = pageBody(page.body);
    next = pastWindow(decoded.rows, scope, kind) ? null : decoded.next;
    return decoded.rows.map(row => ({ row, receivedAt: page.receivedAt }));
  });
  if (next !== null) throw new Error('Phoenix account history does not cover the complete maker tape.');
  return result;
}

function fromHexId(value: unknown, legacyFixtureIds: ReadonlyMap<string, Intent> | undefined) {
  if (typeof value !== 'string' || !/^(?:0x)?[0-9a-fA-F]{32}$/.test(value)) return null;
  const hex = value.replace(/^0x/, '');
  const id = String(BigInt('0x' + Buffer.from(hex, 'hex').reverse().toString('hex')));
  if (legacyFixtureIds && !legacyFixtureIds.has(id)) {
    const legacy = String(BigInt('0x' + hex));
    if (legacyFixtureIds.has(legacy)) return legacy;
  }
  return id;
}

function sequence(value: unknown) {
  if (typeof value !== 'string' || !/^-?(0|[1-9]\d{0,19})$/.test(value)) throw new Error('Invalid Phoenix venue sequence number.');
  const number = BigInt(value);
  if (number < -(1n << 63n) || number >= (1n << 64n)) throw new Error('Phoenix venue sequence is outside the 64-bit range.');
  return String(BigInt.asUintN(64, number));
}

function lots(value: unknown, scale: bigint) {
  if (typeof value !== 'string' || !/^-?\d{1,24}(\.\d{1,24})?$/.test(value)) throw new Error('Invalid Phoenix price or quantity.');
  const [whole, fraction = ''] = value.replace(/^-/, '').split('.');
  const divisor = 10n ** BigInt(fraction.length);
  const scaled = BigInt(whole + fraction) * scale;
  if (scaled % divisor) throw new Error('Phoenix amount does not align to the frozen lot size.');
  return scaled / divisor * (value.startsWith('-') ? -1n : 1n);
}

function side(value: unknown) {
  if (value === 'buy' || value === 'bid') return 'buy';
  if (value === 'sell' || value === 'ask') return 'sell';
  throw new Error('Invalid Phoenix order side.');
}

function fillPriceMatches(value: unknown, acknowledged: bigint) {
  if (typeof value !== 'string' || !/^\d{1,24}(\.\d{1,24})?$/.test(value) || acknowledged <= 0n) return false;
  const [whole, fraction = ''] = value.split('.');
  const divisor = 10n ** BigInt(fraction.length);
  const error = (BigInt(whole + fraction) * QUOTE_LOTS_PER_USD - acknowledged * divisor) * 1_000_000n;
  return error >= -divisor && error <= divisor;
}

function cursor(row: Row, eventIndex: unknown = row.eventIndex) {
  return { slot: index(row.slot, 'slot', 1), slotIndex: index(row.slotIndex, 'transaction index'),
    instructionIndex: index(row.instructionIndex, 'instruction index'), eventIndex: index(eventIndex, 'event index') };
}

const byCursor = (a: ReturnType<typeof cursor>, b: ReturnType<typeof cursor>) => a.slot - b.slot || a.slotIndex - b.slotIndex ||
  a.instructionIndex - b.instructionIndex || a.eventIndex - b.eventIndex;

export function importPhoenixAccountHistory(value: unknown, tape: TapeScope, lifecycle: QuoteLifecycleEvent[], fixture = false) {
  const recording = value as Recording;
  if (!recording || recording.protocol !== protocol || !recording.scope ||
      Object.entries(tape).some(([key, expected]) => recording.scope[key as keyof TapeScope] !== expected)) {
    throw new Error('Phoenix account recording must match the sealed maker run and time window.');
  }
  const scope = { ...tape, ...accountScope(recording.scope) };
  const orderRows = recordedRows(recording.orders, scope, 'orders');
  const tradeRows = recordedRows(recording.trades, scope, 'trades');
  const scale = 10n ** BigInt(index(scope.baseLotsDecimals, 'market base decimals', 0, 9));
  const intents = new Map(lifecycle.filter((row): row is Intent => row.kind === 'intent').map(row => [row.clientOrderId, row]));
  const matches = new Set<string>();
  const issues: { clientOrderId: string; reason: string }[] = [];
  const events: unknown[] = [];
  const tradesBySequence = new Map<string, typeof tradeRows>();
  for (const entry of tradeRows) {
    const row = entry.row;
    if (row.marketSymbol !== 'SOL' || row.traderPdaIndex !== scope.traderPdaIndex || row.subaccountIndex !== scope.subaccountIndex ||
        row.liquidity !== 'maker' || row.orderSequenceNumber === null) continue;
    const at = timestamp(row.timestamp);
    if (at < Math.floor(scope.startAt / 1000) * 1000 || at > scope.endAt) continue;
    const key = sequence(row.orderSequenceNumber);
    const entries = tradesBySequence.get(key) ?? [];
    entries.push(entry);
    tradesBySequence.set(key, entries);
  }
  for (const { row, receivedAt } of orderRows) {
    if (row.marketSymbol !== 'SOL' || row.traderPdaIndex !== scope.traderPdaIndex || row.traderSubaccountIndex !== scope.subaccountIndex) continue;
    const indexedAt = timestamp(row.createdAt);
    if (indexedAt < Math.floor(scope.startAt / 1000) * 1000 || indexedAt > scope.endAt) continue;
    const intended = object(row.intended);
    const placed = row.placedOrder === null ? null : object(row.placedOrder);
    const intendedId = fromHexId(intended.clientOrderId, fixture ? intents : undefined);
    const placedId = fromHexId(placed?.clientOrderId, fixture ? intents : undefined);
    const id = placedId ?? intendedId;
    const intent = id ? intents.get(id) : undefined;
    if (!intent) {
      if (intendedId && intents.has(intendedId)) throw new Error('Phoenix placed order client ID conflicts with the intended client ID.');
      continue;
    }
    const clientOrderId = intent.clientOrderId;
    if (matches.has(clientOrderId)) throw new Error('Multiple Phoenix order rows reference one locked quote ID.');
    matches.add(clientOrderId);
    if (!placed) {
      issues.push({ clientOrderId, reason: 'placement-unavailable' });
      continue;
    }
    const venueAt = timestamp(placed.transactionTimestamp);
    const orderSequenceNumber = sequence(placed.orderSequenceNumber);
    const limitPrice = lots(placed.price, QUOTE_LOTS_PER_USD);
    const accepted = lots(placed.baseQty, scale);
    if ((intendedId && placedId && intendedId !== placedId) || intended.isPostOnly !== true || row.fillBeforePlacement != null || side(intended.side) !== intent.side ||
        side(placed.side) !== intent.side || limitPrice !== BigInt(intent.limitPriceQuoteLotsPerSol) || accepted <= 0n ||
        accepted > BigInt(intent.requestedBaseLots) || venueAt < Math.floor(intent.at / 1000) * 1000 ||
        venueAt > scope.endAt || indexedAt < Math.floor(intent.at / 1000) * 1000 || indexedAt > scope.endAt) {
      throw new Error('Phoenix history acknowledgment conflicts with its locked quote intent.');
    }
    const sequenceBits = BigInt(orderSequenceNumber);
    const bookSequence = intent.side === 'buy' && sequenceBits < (1n << 63n) ? BigInt.asUintN(64, ~sequenceBits) : sequenceBits;
    const identity = { orderSequenceNumber: String(bookSequence), side: intent.side, limitPriceQuoteLotsPerSol: String(limitPrice) };
    const placement = cursor(row, placed.eventIndex);
    const ack = { kind: 'ack', clientOrderId, ...identity, ...placement, signature: null, receivedAt, venueAt, acceptedBaseLots: String(accepted) };
    const fills = (tradesBySequence.get(orderSequenceNumber) ?? []).map(entry => ({ ...entry, cursor: cursor(entry.row) }))
      .sort((a, b) => byCursor(a.cursor, b.cursor));
    let remaining = accepted;
    const seen = new Map<string, string>();
    const fillEvents = [];
    for (const entry of fills) {
      const trade = entry.row;
      const signature = trade.signature;
      const ordinal = Object.values(entry.cursor).join(':');
      const content = JSON.stringify(trade);
      if (seen.has(ordinal)) {
        if (seen.get(ordinal) !== content) throw new Error('Conflicting Phoenix maker fills share an event cursor.');
        continue;
      }
      seen.set(ordinal, content);
      const fillAt = timestamp(trade.timestamp);
      const delta = lots(trade.baseLotsDelta, scale);
      const filled = intent.side === 'buy' ? delta : -delta;
      if (byCursor(entry.cursor, placement) <= 0 || fillAt < venueAt || filled <= 0n || filled > remaining ||
          !fillPriceMatches(trade.price, limitPrice) ||
          lots(trade.baseLotsAfter, scale) - lots(trade.baseLotsBefore, scale) !== delta) {
        throw new Error('Phoenix maker fill conflicts with its acknowledged quote.');
      }
      remaining -= filled;
      fillEvents.push({ kind: 'fill', ...identity, ...entry.cursor, signature, receivedAt: entry.receivedAt, venueAt: fillAt,
        filledBaseLots: String(filled), remainingBaseLots: String(remaining) });
    }
    if (row.currentOrderState === null) {
      issues.push({ clientOrderId, reason: 'order-checkpoint-unavailable' });
      continue;
    }
    const state = object(row.currentOrderState);
    const cancelledAt = state.cancelledAt === null ? null : timestamp(state.cancelledAt);
    const lastFillAt = state.lastFillAt === null ? null : timestamp(state.lastFillAt);
    const stateRemaining = lots(state.remainingBaseQty, scale);
    const released = lots(state.releasedBaseQty, scale);
    const filled = lots(state.filledBaseQty, scale);
    if (sequence(state.orderSequenceNumber) !== orderSequenceNumber || side(state.side) !== intent.side ||
        lots(state.price, QUOTE_LOTS_PER_USD) !== limitPrice || lots(state.baseQty, scale) !== accepted ||
        released < 0n || filled < 0n || stateRemaining < 0n) throw new Error('Phoenix order checkpoint conflicts with its acknowledged quote.');
    if ((cancelledAt !== null && cancelledAt > scope.endAt) || (lastFillAt !== null && lastFillAt > scope.endAt) ||
        filled !== accepted - remaining || stateRemaining + released !== remaining ||
        (cancelledAt === null && released !== 0n) || (cancelledAt !== null && (stateRemaining !== 0n || released === 0n))) {
      issues.push({ clientOrderId, reason: 'checkpoint-and-fills-do-not-reconcile-within-tape' });
      continue;
    }
    events.push(ack, ...fillEvents);
    if (cancelledAt !== null) events.push({ kind: 'history-cancel', ...identity, clientOrderId, receivedAt, venueAt: cancelledAt,
      releasedBaseLots: String(released) });
  }
  const evidence = parseAccountEvidence({ ...scope, protocol: accountProtocol, source: fixture ? 'phoenix-history-fixture' : 'phoenix-history',
    initialPositionBaseLots: null, events }, tape);
  return { evidence, history: { trader: scope.trader, traderPdaIndex: scope.traderPdaIndex, subaccountIndex: scope.subaccountIndex,
    startAt: scope.startAt, endAt: scope.endAt, orderRows: orderRows.length, tradeRows: tradeRows.length, matchedOrderRows: matches.size, issues } };
}
