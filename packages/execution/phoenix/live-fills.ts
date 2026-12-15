import { appendFileSync, closeSync, fsyncSync, openSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { measurePerpFlow, normalizePhoenixFill } from './trades.ts';
import type { PhoenixPrint } from './market.ts';

export type PhoenixLiveFillFrame = { receivedAt: number } & ({ kind: 'ready' | 'pulse' | 'gap' | 'end' } | { kind: 'fills'; fills: PhoenixPrint[] });
type Frame = PhoenixLiveFillFrame;
const format = 'phoenix-sol-live-fills-v1';
const maxIdleMs = 5_000;

export function recordLiveFills(path: string, onFrame?: (frame: Frame) => void, symbol = 'SOL') {
  const file = openSync(path, 'wx', 0o600);
  appendFileSync(file, JSON.stringify({ kind: 'header', format, ...(symbol === 'SOL' ? {} : { symbol }) }) + '\n');
  const write = (frame: Frame) => {
    appendFileSync(file, JSON.stringify(frame) + '\n');
    onFrame?.(frame);
  };
  return {
    ...liveFillObserver(symbol,write),
    close() {
      try { write({ kind: 'end', receivedAt: Date.now() }); fsyncSync(file); }
      finally { closeSync(file); }
    },
  };
}

/** Normalizes Phoenix fill subscriptions for the recorder and read-only viewers. */
export function liveFillObserver(symbol: string, write: (frame: Frame) => void) {
  let ready = false;
  return {
    frame(message: Record<string, unknown>, receivedAt: number) {
      const subscription = message.subscription as { channel?: string; marketSymbol?: string } | undefined;
      if (subscription?.channel === 'fills' && subscription.marketSymbol === symbol) {
        if (message.type === 'subscriptionConfirmed' || (message.channel === 'subscriptionStatus' && message.status === 'subscribed')) {
          ready = true;
          write({ kind: 'ready', receivedAt });
        } else if (message.channel === 'error' || message.type === 'subscriptionError' || message.status === 'unsubscribed') {
          if (ready) write({ kind: 'gap', receivedAt });
          ready = false;
        }
        return true;
      }
      if (message.channel === 'fills') {
        if (!ready || message.symbol !== symbol || !Array.isArray(message.fills) || !message.fills.length) return true;
        let fills: PhoenixPrint[];
        try { fills = message.fills.map(row => normalizePhoenixFill(row, symbol)); }
        catch { write({ kind: 'gap', receivedAt }); ready = false; return true; }
        write({ kind: 'fills', receivedAt, fills });
        return true;
      }
      if (ready && message.channel === 'l2Book' && message.coin === symbol) write({ kind: 'pulse', receivedAt });
      return false;
    },
    disconnected() {
      if (ready) write({ kind: 'gap', receivedAt: Date.now() });
      ready = false;
    },
  };
}

export async function loadPhoenixLiveFills(path: string, expectedSymbol = 'SOL') {
  const raw = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!raw) return undefined;
  const [header, ...frames] = raw.trimEnd().split('\n').map(line => JSON.parse(line)) as [{ kind: string; format: string; symbol?: string }, ...Frame[]];
  const end = frames.pop();
  if (header?.kind !== 'header' || header.format !== format || (header.symbol ?? 'SOL') !== expectedSymbol || end?.kind !== 'end') {
    throw new Error('Phoenix live fills tape is incomplete or belongs to a different market.');
  }
  let previous = 0;
  for (const frame of frames) {
    if (!Number.isSafeInteger(frame.receivedAt) || frame.receivedAt < previous || frame.receivedAt > end.receivedAt ||
        !['ready', 'gap', 'pulse', 'fills'].includes(frame.kind)) throw new Error('Invalid Phoenix live fill event.');
    previous = frame.receivedAt;
    if (frame.kind === 'fills' && (!Array.isArray(frame.fills) || !frame.fills.length || frame.fills.some(fill =>
      !Number.isSafeInteger(fill.eventAt) || fill.eventAt <= 0 || typeof fill.signature !== 'string' || !fill.signature ||
      typeof fill.instruction !== 'string' || !Number.isFinite(fill.takerBase) || !Number.isFinite(fill.takerQuote) ||
      fill.takerBase === 0 || fill.takerQuote === 0 || Math.sign(fill.takerBase) === Math.sign(fill.takerQuote)))) {
      throw new Error('Invalid Phoenix live fill batch.');
    }
  }
  const endAt = end.receivedAt;
  const flowAt = (at: number, windowMs: number) => at <= endAt ? phoenixLiveFlowAt(frames, at, windowMs) : undefined;
  return { raw, flowAt, frames, endAt };
}

export function phoenixLiveFlowAt(frames: readonly PhoenixLiveFillFrame[], at: number, windowMs: number) {

  const from = at - windowMs;
  let activeFrom: number | undefined;
  let lastPulse = 0;
  let seenPrint = false;
  let fills: PhoenixPrint[] = [];
  for (const frame of frames) {
    if (frame.receivedAt >= at) break;
    if (frame.kind === 'ready' || frame.kind === 'gap' || frame.kind === 'end') {
      activeFrom = frame.kind === 'ready' ? frame.receivedAt : undefined;
      lastPulse = frame.receivedAt;
      seenPrint = false;
      fills = [];
    } else if (activeFrom !== undefined) {
      if (frame.receivedAt - lastPulse > maxIdleMs) {
        activeFrom = frame.receivedAt;
        seenPrint = false;
        fills = [];
      }
      lastPulse = frame.receivedAt;
      if (frame.kind === 'fills') {
        seenPrint = true;
        const coveredFrom = activeFrom;
        fills.push(...frame.fills.filter(fill => fill.eventAt >= coveredFrom && fill.eventAt <= frame.receivedAt));
      }
    }
  }
  if (!seenPrint || activeFrom === undefined || activeFrom > from || at - lastPulse > maxIdleMs) return;
  return { ...measurePerpFlow(fills, from, lastPulse, at), source: 'phoenix-websocket' as const };
}
