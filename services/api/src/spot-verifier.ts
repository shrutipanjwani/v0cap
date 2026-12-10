import { setTimeout as delay } from 'node:timers/promises';
import { spotPools } from './spot-trades.ts';
import type { ChainVerification, StreamReceipt } from './verified-spot.ts';

const retryMs = 1_500;
const maxWaitMs = 12_000;
const cacheTtlMs = 20_000;
const signatureLimit = 300;

type IndexedSignature = { signature: string; slot: number; blockTime: number | null; err: unknown };
type Observation = { slot: number; eventAt: number; verifiedAt: number };
type PoolState = { pending: Map<string, StreamReceipt>; cache: Map<string, Observation> };

async function poolIndex(rpc: string, pool: string, signal: AbortSignal): Promise<IndexedSignature[]> {
  const response = await fetch(rpc, {
    method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSignaturesForAddress', params: [pool, { commitment: 'confirmed', limit: signatureLimit }] }),
  });
  if (!response.ok) throw new Error(`Solana pool index HTTP ${response.status}.`);
  const body = await response.json() as { result?: IndexedSignature[] };
  if (!Array.isArray(body.result) || body.result.length > signatureLimit) throw new Error('Invalid Solana pool index response.');
  return body.result;
}

export function createSpotVerifier(rpcs: readonly string[], emit: (row: ChainVerification) => void) {
  const pools = new Map<string, PoolState>(spotPools.map(({ address }) => [address, { pending: new Map(), cache: new Map() }]));
  const signal = new AbortController();
  let stale = 0;
  let requests = 0;
  let errors = 0;

  function verify(receipt: StreamReceipt, indexed: Observation | undefined) {
    if (!indexed || indexed.slot !== receipt.sourceSlot) return false;
    emit({ kind: 'verification', status: 'verified', tx: receipt.tx, pool: receipt.pool,
      slot: indexed.slot, eventAt: indexed.eventAt, verifiedAt: Math.max(receipt.receivedAt, indexed.verifiedAt), pools: [receipt.pool] });
    return true;
  }

  async function refresh(pool: string) {
    for (const rpc of rpcs) {
      if (signal.signal.aborted) return;
      requests++;
      try {
        return await poolIndex(rpc, pool, signal.signal);
      } catch {
        if (!signal.signal.aborted) errors++;
      }
    }
  }

  const worker = (async () => {
    while (!signal.signal.aborted) {
      await Promise.all([...pools].map(async ([pool, state]) => {
        if (!state.pending.size) return;
        const recent = await refresh(pool);
        if (signal.signal.aborted) return;
        const at = Date.now();
        if (recent) {
          state.cache.clear();
          for (const row of recent) {
            if (row?.err !== null || typeof row.signature !== 'string' || !Number.isSafeInteger(row.slot) || row.slot <= 0 ||
                row.blockTime === null || !Number.isSafeInteger(row.blockTime) || row.blockTime <= 0) continue;
            state.cache.set(row.signature, { slot: row.slot, eventAt: row.blockTime * 1_000, verifiedAt: at });
          }
        }
        for (const [tx, receipt] of state.pending) {
          if (verify(receipt, state.cache.get(tx))) state.pending.delete(tx);
          else if (at - receipt.receivedAt >= maxWaitMs) {
            state.pending.delete(tx);
            stale++;
            emit({ kind: 'verification', status: 'unavailable', tx, pool, verifiedAt: at, reason: recent ? 'not-found' : 'rpc-error' });
          }
        }
      }));
      await delay(retryMs, undefined, { signal: signal.signal }).catch(error => {
        if (!signal.signal.aborted) throw error;
      });
    }
  })().then(() => ({ ok: true }) as const, (error: unknown) => ({ ok: false, error }) as const);

  return {
    add(receipt: StreamReceipt) {
      const state = pools.get(receipt.pool);
      if (!state) throw new Error('Unexpected Solana pool in the trade stream.');
      const cached = state.cache.get(receipt.tx);
      if (cached && receipt.receivedAt - cached.verifiedAt <= cacheTtlMs && verify(receipt, cached)) return;
      state.pending.set(receipt.tx, receipt);
    },
    async stop() {
      signal.abort();
      const result = await worker;
      if (!result.ok) throw result.error;
      for (const [pool, state] of pools) {
        for (const tx of state.pending.keys()) emit({ kind: 'verification', status: 'unavailable', tx, pool, verifiedAt: Date.now(), reason: 'timeout' });
      }
      return { requests, errors, expired: stale, outstanding: [...pools.values()].reduce((total, state) => total + state.pending.size, 0) };
    },
  };
}
