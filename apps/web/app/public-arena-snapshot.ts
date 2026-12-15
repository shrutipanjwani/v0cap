import type { ArenaSimulation } from '@market-reps/arena-contract';

export async function publicArenaSnapshot(): Promise<ArenaSimulation[] | undefined> {
  const origin = process.env.MARKET_REPS_API_URL || 'http://127.0.0.1:8080';
  try {
    const response = await fetch(new URL('/api/arena/simulations', origin), {
      cache:'no-store', redirect:'error', signal:AbortSignal.timeout(4000),
    });
    if (!response.ok) return;
    const rows: unknown = await response.json();
    if (Array.isArray(rows)) return rows;
  } catch {}
}
