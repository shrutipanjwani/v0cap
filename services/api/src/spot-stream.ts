import { openEvidenceStore } from './evidence.ts';
import { spotPools } from './spot-trades.ts';

const endpoint = 'wss://stream.coingecko.com/v1';
const channel = JSON.stringify({ channel: 'OnchainTrade' });
const NodeWebSocket = WebSocket as unknown as new (url: string, options: { headers: Record<string, string> }) => WebSocket;

export class SpotBudgetError extends Error {
  readonly retryAfter: number;
  readonly dailyLimitReached: boolean;

  constructor(retryAfter: number, dailyLimitReached: boolean) {
    super(`The market data budget is unavailable. Retry in ${retryAfter}s.`);
    this.retryAfter = retryAfter;
    this.dailyLimitReached = dailyLimitReached;
  }
}

export function reserveSpotStream(maxFrames: number) {
  const key = process.env.COINGECKO_ANALYST_API_KEY || process.env.COINGECKO_PRO_API_KEY;
  if (!key) throw new Error('A CoinGecko Analyst or Pro API key is required.');
  const dailyLimit = Number(process.env.MARKET_REPS_DAILY_LIVE_CAPTURES || 120);
  if (!Number.isSafeInteger(dailyLimit) || dailyLimit < 1) throw new Error('Invalid daily market data budget.');
  const reservedCredits = Math.ceil(maxFrames / 10) + 1;
  if (reservedCredits > dailyLimit) throw new Error('The requested CoinGecko frame cap exceeds the daily market data budget.');
  const budget = openEvidenceStore();
  try {
    const limit = budget.reserveLiveCapture(Date.now(), 15_000, dailyLimit, reservedCredits);
    if (limit) throw new SpotBudgetError(limit.retryAfter, limit.dailyLimitReached);
    return { key, reservedCredits };
  } finally { budget.close(); }
}

export function streamSpotTrades(key: string, durationMs: number, maxFrames: number,
  onTrade: (frame: Record<string, unknown>, receivedAt: number) => void, signal?: AbortSignal) {
  return new Promise<{ reason: string; frames: number; durationMs: number; subscriptionConfirmed: boolean }>((resolve, reject) => {
    let socket: WebSocket;
    try { socket = new NodeWebSocket(endpoint, { headers: { 'x-cg-pro-api-key': key } }); } catch {
      reject(new Error('Could not open the CoinGecko WebSocket.'));
      return;
    }
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    const started = performance.now();
    let frames = 0;
    let subscribed = false;
    let subscriptionConfirmed = false;
    const timer = setTimeout(() => finish('duration'), durationMs);

    function close() {
      listeners.abort();
      clearTimeout(timer);
      socket.close();
    }
    function finish(reason: string) {
      if (listeners.signal.aborted) return;
      close();
      resolve({ reason, frames, durationMs: Math.round(performance.now() - started), subscriptionConfirmed });
    }

    socket.addEventListener('error', () => finish('connection-error'), options);
    socket.addEventListener('close', () => finish('connection-closed'), options);
    signal?.addEventListener('abort', () => finish('interrupted'), options);
    if (signal?.aborted) finish('interrupted');
    socket.addEventListener('message', event => {
      const receivedAt = Date.now();
      frames++;
      try {
        const envelope = JSON.parse(event.data);
        if (envelope.type === 'reject_subscription' || (typeof envelope.code === 'number' && envelope.code >= 4_000)) {
          finish('subscription-rejected');
          return;
        }
        if (envelope.type === 'welcome' && !subscribed) {
          subscribed = true;
          socket.send(JSON.stringify({ command: 'subscribe', identifier: channel }));
        }
        if (envelope.type === 'confirm_subscription' && envelope.identifier === channel && !subscriptionConfirmed) {
          subscriptionConfirmed = true;
          socket.send(JSON.stringify({ command: 'message', identifier: channel, data: JSON.stringify({
            'network_id:pool_addresses': spotPools.map(pool => `solana:${pool.address}`), action: 'set_pools',
          }) }));
        }
        const trade = envelope.message ?? envelope;
        if (trade?.c === 'G2') onTrade(trade as Record<string, unknown>, receivedAt);
        if (frames >= maxFrames) finish('frame-limit');
      } catch (error) {
        close();
        reject(new Error('Could not process the CoinGecko stream frame.', { cause: error }));
      }
    }, options);
  });
}
