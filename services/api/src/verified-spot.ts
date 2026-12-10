import { appendFileSync, closeSync, fsyncSync, openSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { createSpotVerifier } from './spot-verifier.ts';
import { spotPools } from './spot-trades.ts';
import { streamSpotTrades } from './spot-stream.ts';

export type StreamReceipt = {
  kind: 'trade'; pool: string; tx: string; side: 'buy' | 'sell'; usd: number;
  sourceSlot: number; providerAt: number; receivedAt: number;
};
export type ChainVerification = { kind: 'verification'; tx: string; verifiedAt: number; pool?: string } & (
  { status: 'verified'; slot: number; eventAt: number; pools: string[] } |
  { status: 'unavailable'; reason?: 'rate-limited' | 'rpc-error' | 'not-found' | 'invalid-response' | 'timeout' }
);
export type VerifiedSpotHeader = { kind: 'header'; format: 'coingecko-sol-stream-v1'; startedAt: number; pools: typeof spotPools };
export type VerifiedSpotGap = { kind: 'gap'; startAt: number; endAt: number };
export type VerifiedSpotEnd = { kind: 'end'; streamEndedAt: number; reason: string; frames: number };

const poolAddresses = new Set<string>(spotPools.map(pool => pool.address));

function normalizeTrade(frame: Record<string, unknown>, receivedAt: number): StreamReceipt | undefined {
  const { n, pa, tx, ty, vo, bn, t } = frame;
  if (n !== 'solana' || typeof pa !== 'string' || !poolAddresses.has(pa) || typeof tx !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(tx) ||
      (ty !== 'b' && ty !== 's') || typeof vo !== 'number' || !Number.isFinite(vo) || vo <= 0 ||
      typeof bn !== 'number' || !Number.isSafeInteger(bn) || bn <= 0 || typeof t !== 'number' || !Number.isSafeInteger(t) || t <= 0) return;
  return { kind: 'trade', pool: pa, tx, side: ty === 'b' ? 'buy' : 'sell', usd: vo, sourceSlot: bn, providerAt: t, receivedAt };
}

export async function captureVerifiedSpot(path: string, key: string, rpcs: readonly string[], durationMs: number, maxFrames: number, signal: AbortSignal) {
  const file = openSync(path, 'wx', 0o600);
  const deadline = performance.now() + durationMs;
  const startedAt = Date.now();
  const unique = new Set<string>();
  const signatures = new Set<string>();
  const failures: Record<string, number> = {};
  let frames = 0;
  let receipts = 0;
  let verifiedTransactions = 0;
  let subscriptionConfirmed = false;
  let gapSince: number | undefined;
  let reconnects = 0;
  let reason = 'duration';
  const write = (value: VerifiedSpotHeader | VerifiedSpotEnd | VerifiedSpotGap | StreamReceipt | ChainVerification) => appendFileSync(file, `${JSON.stringify(value)}\n`);
  const verifier = createSpotVerifier(rpcs, row => {
    if (row.status === 'verified') verifiedTransactions++;
    else if (row.reason) failures[row.reason] = (failures[row.reason] ?? 0) + 1;
    write(row);
  });
  let verifierClosed = false;
  function closeGap(at: number) {
    if (gapSince !== undefined) {
      write({ kind: 'gap', startAt: gapSince, endAt: at });
      gapSince = undefined;
    }
  }

  try {
    write({ kind: 'header', format: 'coingecko-sol-stream-v1', startedAt, pools: spotPools });
    while (!signal.aborted && frames < maxFrames && performance.now() < deadline) {
      const stream = await streamSpotTrades(key, Math.max(1, Math.ceil(deadline - performance.now())), maxFrames - frames,
        (frame, receivedAt) => {
          const receipt = normalizeTrade(frame, receivedAt);
          if (!receipt) return;
          closeGap(receivedAt);
          const identity = JSON.stringify([receipt.pool, receipt.tx, receipt.side, receipt.usd, frame.to, frame.toq]);
          if (unique.has(identity)) return;
          unique.add(identity);
          write(receipt);
          receipts++;
          const signature = JSON.stringify([receipt.pool, receipt.tx]);
          if (signatures.has(signature)) return;
          signatures.add(signature);
          verifier.add(receipt);
        }, signal);
      subscriptionConfirmed ||= stream.subscriptionConfirmed;
      frames += stream.frames;
      reason = stream.reason;
      if (reason !== 'connection-error' && reason !== 'connection-closed') break;
      gapSince ??= Date.now();
      reconnects++;
      if (performance.now() >= deadline || signal.aborted || frames >= maxFrames) break;
      const wait = Math.min(500 * 2 ** Math.min(reconnects - 1, 4), Math.max(1, deadline - performance.now()));
      await delay(wait, undefined, { signal }).catch(error => { if (!signal.aborted) throw error; });
    }
    const streamEndedAt = Date.now();
    closeGap(streamEndedAt);
    verifierClosed = true;
    const verification = await verifier.stop();
    write({ kind: 'end', streamEndedAt, reason: signal.aborted ? 'interrupted' : reason, frames });
    fsyncSync(file);
    return { reason, frames, durationMs: streamEndedAt - startedAt, subscriptionConfirmed, receipts, verifiedTransactions, failures, reconnects, verification };
  } finally {
    try {
      if (!verifierClosed) await verifier.stop();
    } finally {
      closeSync(file);
    }
  }
}
