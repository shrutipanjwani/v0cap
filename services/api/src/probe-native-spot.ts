import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { decodeNativeSwap, nativePools } from './native-spot.ts';
import type { NativeTransaction } from './native-spot.ts';

type Candidate = { pool: (typeof nativePools)[number]; signature: string; slot: number; receivedAt: number };
type Swap = NonNullable<ReturnType<typeof decodeNativeSwap>> & { kind: 'swap'; receivedAt: number; decodedAt: number };

function listen(endpoint: string, durationMs: number, signal: AbortSignal, onCandidate: (event: Candidate) => boolean) {
  return new Promise<{ subscriptions: number; reason: string }>((settle, reject) => {
    const socket = new WebSocket(endpoint);
    const subscriptions = new Map<number, Candidate['pool']>();
    const events = new AbortController();
    const options = { signal: events.signal };
    const timer = setTimeout(() => finish('duration'), durationMs);

    function close() {
      events.abort();
      clearTimeout(timer);
      socket.close();
    }
    function finish(reason: string) {
      close();
      settle({ subscriptions: subscriptions.size, reason });
    }

    socket.addEventListener('error', () => finish('socket-error'), options);
    socket.addEventListener('close', () => finish('socket-closed'), options);
    signal.addEventListener('abort', () => finish('interrupted'), options);
    socket.addEventListener('open', () => {
      nativePools.forEach((pool, index) => socket.send(JSON.stringify({ jsonrpc: '2.0', id: index + 1, method: 'logsSubscribe',
        params: [{ mentions: [pool.address] }, { commitment: 'confirmed' }] })));
    }, options);
    socket.addEventListener('message', event => {
      const receivedAt = Date.now();
      try {
        const message = JSON.parse(event.data);
        const pool = Number.isSafeInteger(message.id) ? nativePools[message.id - 1] : undefined;
        if (pool && message.error) return finish('subscription-rejected');
        if (pool && Number.isSafeInteger(message.result)) subscriptions.set(message.result, pool);
        if (message.method !== 'logsNotification') return;
        const result = message.params?.result;
        const match = subscriptions.get(message.params?.subscription);
        const { signature, err, logs } = result?.value ?? {};
        const slot = result?.context?.slot;
        if (!match || err !== null || !Number.isSafeInteger(slot) || slot <= 0 || typeof signature !== 'string' ||
            !Array.isArray(logs) || !logs.some(line => /^Program log: Instruction: Swap(?:V2)?$/.test(line))) return;
        if (onCandidate({ pool: match, signature, slot, receivedAt })) finish('candidate-limit');
      } catch (error) {
        close();
        reject(error);
      }
    }, options);
    if (signal.aborted) finish('interrupted');
  });
}

async function readTransaction(endpoint: string, signature: string, signal: AbortSignal) {
  const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(2_500)]),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [signature, {
      encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 1,
    }] }),
  });
  if (!response.ok) return;
  const json = await response.json() as { result?: NativeTransaction | null };
  return json.result ?? undefined;
}

async function probe(seconds: number, limit: number, signal: AbortSignal) {
  const configured = process.env.MARKET_REPS_SOLANA_RPC_URL;
  const http = configured || 'https://api.mainnet.solana.com';
  const fallback = process.env.MARKET_REPS_SOLANA_RPC_FALLBACK_URL || (configured ? undefined : 'https://solana-rpc.publicnode.com');
  const socket = process.env.MARKET_REPS_SOLANA_WS_URL || http.replace(/^http/, 'ws');
  const seen = new Set<string>();
  const candidates = new Map<string, number>();
  const work: Promise<Swap | undefined>[] = [];
  const limitPerPool = Math.floor(limit / nativePools.length);
  let nextRequest = performance.now();
  const stream = await listen(socket, seconds * 1_000, signal, ({ pool, signature, slot, receivedAt }) => {
    const key = `${pool.address}:${signature}`;
    const count = candidates.get(pool.address) ?? 0;
    if (seen.has(key) || count >= limitPerPool) return false;
    seen.add(key);
    candidates.set(pool.address, count + 1);
    const now = performance.now();
    const scheduledAt = Math.max(now, nextRequest);
    nextRequest = scheduledAt + 400;
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(7_000)]);
    work.push((async (): Promise<Swap | undefined> => {
      await delay(scheduledAt - now, undefined, { signal: requestSignal });
      let transaction = await readTransaction(http, signature, requestSignal).catch(() => undefined);
      if (!transaction && fallback && !requestSignal.aborted) transaction = await readTransaction(fallback, signature, requestSignal).catch(() => undefined);
      if (!transaction) return;
      const swap = decodeNativeSwap(pool, signature, slot, transaction);
      if (swap) return { ...swap, kind: 'swap', receivedAt, decodedAt: Date.now() };
    })().catch(() => undefined));
    return seen.size >= limitPerPool * nativePools.length;
  });
  const swaps = (await Promise.all(work)).filter((row): row is Swap => row !== undefined);
  const summary = nativePools.map(pool => {
    const decoded = swaps.filter(swap => swap.pool === pool.address);
    const readiness = decoded.map(swap => swap.decodedAt - swap.eventAt).sort((a, b) => a - b);
    return { venue: pool.venue, candidates: candidates.get(pool.address) ?? 0, decoded: decoded.length,
      within20s: readiness.filter(ms => ms >= 0 && ms < 20_000).length, p95ReadyMs: readiness.at(Math.ceil(readiness.length * 0.95) - 1) ?? null };
  });
  return { swaps, report: { ...stream, pools: summary } };
}

try {
  const [output, duration = '35', candidateLimit = '40', extra] = process.argv.slice(2);
  const seconds = Number(duration);
  const limit = Number(candidateLimit);
  if (!output || extra !== undefined || !Number.isSafeInteger(seconds) || seconds < 5 || seconds > 90 ||
      !Number.isSafeInteger(limit) || limit < 4 || limit > 80 || limit % nativePools.length !== 0) {
    throw new Error('Usage: npm run probe:native-spot -- <new-tape.ndjson> [seconds, 5-90] [candidate limit, even, 4-80]');
  }
  const path = resolve(output);
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    mkdirSync(dirname(path), { recursive: true });
    const startedAt = Date.now();
    const { swaps, report } = await probe(seconds, limit, stop.signal);
    const rows = [{ kind: 'header', format: 'solana-native-spot-v1', startedAt, pools: nativePools }, ...swaps,
      { kind: 'end', endedAt: Date.now(), ...report }];
    writeFileSync(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n', { flag: 'wx', mode: 0o600, flush: true });
    console.log(JSON.stringify({ path, ...report }));
    if (report.pools.some(pool => !pool.decoded)) process.exitCode = 1;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Native Solana spot probe failed.');
  process.exitCode = 1;
}
