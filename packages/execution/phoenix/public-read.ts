import { setTimeout as delay } from 'node:timers/promises';

const cooldowns = new Map<string, number>();

function retryDelay(header: string | null, attempt: number) {
  const fallback = 1000 * 2 ** attempt;
  if (!header) return fallback;
  const seconds = /^\d+(?:\.\d+)?$/.test(header) ? Number(header) : NaN;
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(ms) ? Math.max(fallback, ms) : fallback;
}

export async function readPhoenixPublic(url: string, timeoutMs: number, maxWaitMs = 0) {
  const deadline = Date.now() + maxWaitMs;
  for (let attempt = 0; ; attempt++) {
    let until = cooldowns.get(url) ?? 0;
    while (until > Date.now()) {
      if (until > deadline) throw new Error('Phoenix HTTP 429. Retry after ' + new Date(until).toUTCString());
      await delay(until - Date.now());
      until = cooldowns.get(url) ?? 0;
    }
    cooldowns.delete(url);
    const requestedAt = Date.now();
    const response = await fetch(url, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
    if (response.status !== 429) return { response, requestedAt };
    const next = Date.now() + retryDelay(response.headers.get('retry-after'), attempt);
    cooldowns.set(url, Math.max(next, cooldowns.get(url) ?? 0));
    await response.body?.cancel();
    if (attempt >= 2 || next > deadline) throw new Error('Phoenix HTTP 429. Retry after ' + new Date(next).toUTCString());
  }
}
