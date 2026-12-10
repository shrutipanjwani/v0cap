import { appendFileSync, closeSync, fsyncSync, openSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type { PerpFlowEvidence } from '@market-reps/arena-contract';

const endpoint = 'https://perp-api.phoenix.trade/v1/trades/SOL/fills';
const legacyEndpoint = `${endpoint}?limit=100`;
const pollIntervalMs = 2_000;
const maxPollAgeMs = 5_000;
const voluntaryOrders = new Set(['PlaceMarketOrder', 'PlaceLimitOrder']);
export type PhoenixPrint = { eventAt: number; signature: string; takerBase: number; takerQuote: number; instruction: string };
type Print = PhoenixPrint;
type FlowPoll = { kind: 'poll'; receivedAt: number } & ({ status: 'ok'; fills: Print[]; hasMore: boolean; fromAt?: number; untilAt?: number } |
  { status: 'unavailable'; reason?: 'timeout' | 'rate-limit' | 'upstream' | 'invalid' });
type Header = { kind: 'header'; format: 'phoenix-sol-fills-v1' | 'phoenix-sol-fills-v2'; source: typeof endpoint | typeof legacyEndpoint; startedAt: number };
type End = { kind: 'end'; endedAt: number };

export function normalizePhoenixFill(row: Record<string, unknown>): Print {
  const { marketSymbol, baseQty, quoteQty, timestamp, transactionSignature, instructionType } = row;
  const takerBase = typeof baseQty === 'string' ? Number(baseQty) : NaN;
  const takerQuote = typeof quoteQty === 'string' ? Number(quoteQty) : NaN;
  const eventAt = typeof timestamp === 'string' && /^\d{4}-\d\d-\d\dT/.test(timestamp) ? Date.parse(timestamp) : Number(timestamp);
  if (marketSymbol !== 'SOL' || typeof transactionSignature !== 'string' || !transactionSignature || typeof instructionType !== 'string' ||
      !Number.isSafeInteger(eventAt) || eventAt <= 0 || !Number.isFinite(takerBase) || takerBase === 0 || !Number.isFinite(takerQuote) ||
      takerQuote === 0 || Math.sign(takerBase) === Math.sign(takerQuote)) throw new Error('Invalid Phoenix fill.');
  return { eventAt, signature: transactionSignature, takerBase, takerQuote, instruction: instructionType };
}

export function measurePerpFlow(fills: Print[], from: number, receivedAt: number, knownAt = receivedAt): PerpFlowEvidence {
  const eligible = fills.filter(fill => fill.eventAt > from && fill.eventAt <= knownAt && voluntaryOrders.has(fill.instruction));
  const volumeUsd = eligible.reduce((sum, fill) => sum + Math.abs(fill.takerQuote), 0);
  const buyUsd = eligible.reduce((sum, fill) => sum + (fill.takerBase > 0 ? Math.abs(fill.takerQuote) : 0), 0);
  return { status: 'usable', receivedAt, tradeCount: eligible.length, volumeUsd, buyShare: volumeUsd ? buyUsd / volumeUsd : 0 };
}

export async function capturePhoenixFlow(path: string, durationMs: number, flowWindowMs: number, signal: AbortSignal) {
  const fd = openSync(path, 'wx', 0o600);
  const stop = AbortSignal.any([signal, AbortSignal.timeout(durationMs)]);
  let successfulPolls = 0;
  const failures: Partial<Record<'timeout' | 'rate-limit' | 'upstream' | 'invalid', number>> = {};
  const write = (row: Header | FlowPoll | End) => appendFileSync(fd, JSON.stringify(row) + '\n');
  try {
    write({ kind: 'header', format: 'phoenix-sol-fills-v2', source: endpoint, startedAt: Date.now() });
    while (!stop.aborted) {
      let due = performance.now() + pollIntervalMs;
      const untilAt = Date.now();
      const fromAt = untilAt - flowWindowMs - maxPollAgeMs;
      const deadline = AbortSignal.timeout(3_000);
      let reason: 'timeout' | 'rate-limit' | 'upstream' | 'invalid' = 'upstream';
      let poll: FlowPoll;
      try {
        const response = await fetch(`${endpoint}?limit=100&startTime=${fromAt}&endTime=${untilAt}`, {
          cache: 'no-store', redirect: 'error', signal: AbortSignal.any([stop, deadline]),
        });
        if (response.status === 429) {
          reason = 'rate-limit';
          const retry = response.headers.get('retry-after');
          const wait = retry && /^\d+$/.test(retry) ? Number(retry) * 1_000 : retry ? Date.parse(retry) - Date.now() : 0;
          due = performance.now() + Math.max(5_000, Number.isFinite(wait) ? wait : 0);
        }
        if (!response.ok) throw new Error('Phoenix fill page unavailable.');
        reason = 'invalid';
        const result = await response.json() as { data?: Record<string, unknown>[]; hasMore?: boolean };
        const receivedAt = Date.now();
        if (!Array.isArray(result.data) || result.data.length > 100 || typeof result.hasMore !== 'boolean') throw new Error('Invalid Phoenix fill page.');
        const fills = result.data.map(normalizePhoenixFill).sort((a, b) => b.eventAt - a.eventAt);
        if (fills.some(fill => fill.eventAt < fromAt || fill.eventAt >= untilAt)) throw new Error('Phoenix returned fills outside the requested range.');
        poll = { kind: 'poll', status: 'ok', receivedAt, fills, hasMore: result.hasMore, fromAt, untilAt };
        successfulPolls++;
      } catch {
        if (stop.aborted) break;
        if (deadline.aborted) reason = 'timeout';
        failures[reason] = (failures[reason] ?? 0) + 1;
        poll = { kind: 'poll', status: 'unavailable', receivedAt: Date.now(), reason };
      }
      write(poll);
      await delay(Math.max(1, due - performance.now()), undefined, { signal: stop }).catch(error => { if (!stop.aborted) throw error; });
    }
    write({ kind: 'end', endedAt: Date.now() });
    fsyncSync(fd);
  } finally { closeSync(fd); }
  return { successfulPolls, failures };
}

export async function loadPhoenixFlow(path: string) {
  const raw = await readFile(path, 'utf8');
  const [header, ...polls] = raw.trimEnd().split('\n').map(line => JSON.parse(line)) as [Header, ...(FlowPoll | End)[]];
  const end = polls.pop();
  const ranged = header?.format === 'phoenix-sol-fills-v2';
  if (header?.kind !== 'header' || (ranged ? header.source !== endpoint : header.format !== 'phoenix-sol-fills-v1' || header.source !== legacyEndpoint) ||
      !Number.isSafeInteger(header.startedAt) || end?.kind !== 'end' || !Number.isSafeInteger(end.endedAt) || end.endedAt < header.startedAt) {
    throw new Error('Phoenix fills tape is incomplete.');
  }
  const lastAt = end.endedAt;
  let previous = header.startedAt;
  const flowPolls = polls.map(poll => {
    if (poll.kind !== 'poll' || !Number.isSafeInteger(poll.receivedAt) || poll.receivedAt < previous || poll.receivedAt > lastAt ||
        (poll.status !== 'ok' && poll.status !== 'unavailable')) throw new Error('Invalid recorded Phoenix fill poll.');
    previous = poll.receivedAt;
    if (poll.status === 'ok' && (!Array.isArray(poll.fills) || poll.fills.length > 100 || typeof poll.hasMore !== 'boolean' ||
        poll.fills.some((fill, index) => !Number.isSafeInteger(fill.eventAt) || fill.eventAt <= 0 || typeof fill.signature !== 'string' || !fill.signature ||
          !Number.isFinite(fill.takerBase) || !Number.isFinite(fill.takerQuote) || fill.takerBase === 0 || fill.takerQuote === 0 ||
          Math.sign(fill.takerBase) === Math.sign(fill.takerQuote) || typeof fill.instruction !== 'string' ||
          (index > 0 && fill.eventAt > poll.fills[index - 1].eventAt)))) throw new Error('Invalid recorded Phoenix fills.');
    if (ranged && poll.status === 'ok') {
      const { fromAt, untilAt } = poll;
      if (fromAt === undefined || untilAt === undefined || !Number.isSafeInteger(fromAt) || !Number.isSafeInteger(untilAt) ||
          fromAt >= untilAt || untilAt > poll.receivedAt || poll.fills.some(fill => fill.eventAt < fromAt || fill.eventAt >= untilAt)) {
        throw new Error('Invalid recorded Phoenix fill bounds.');
      }
    }
    return poll;
  });

  const availablePolls = ranged ? flowPolls.filter(poll => poll.status === 'ok') : flowPolls;
  function flowAt(at: number, windowMs: number): PerpFlowEvidence {
    let index = availablePolls.length - 1;
    while (index >= 0 && availablePolls[index].receivedAt >= at) index--;
    const poll: FlowPoll | undefined = availablePolls[index];
    const empty = { receivedAt: poll?.receivedAt ?? null, tradeCount: null, volumeUsd: null, buyShare: null };
    if (at > lastAt || poll?.status !== 'ok' || at - (poll.untilAt ?? poll.receivedAt) > maxPollAgeMs) return { ...empty, status: 'unavailable' };
    const from = at - windowMs;
    if ((poll.fromAt !== undefined && poll.fromAt > from) || (poll.hasMore && !poll.fills.some(fill => fill.eventAt <= from))) {
      return { ...empty, status: 'window-uncovered' };
    }
    const recovered = ranged && flowPolls.some(row => row.status === 'unavailable' && row.receivedAt > poll.receivedAt && row.receivedAt < at);
    return { ...measurePerpFlow(poll.fills, from, poll.receivedAt),
      ...(recovered && { keptAfterFailedRefresh: true }) };
  }

  const successfulPolls = flowPolls.filter(poll => poll.status === 'ok').length;
  return { raw, startAt: header.startedAt, endAt: lastAt, flowAt, stats: { successfulPolls, unavailablePolls: flowPolls.length - successfulPolls } };
}
