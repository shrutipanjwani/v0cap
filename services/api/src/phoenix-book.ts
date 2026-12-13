import { isPhoenixSymbol, parseBookSnapshot } from '@market-reps/execution/phoenix';
import { phoenixBookSnapshot } from '@market-reps/execution/phoenix/tape';

export async function readPhoenixBook(symbol: string) {
  if (!isPhoenixSymbol(symbol)) throw new Error('Unknown market.');
  const requestedAt = Date.now();
  const response = await fetch(phoenixBookSnapshot(symbol), {
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(1000),
  });
  if (!response.ok || Number(response.headers.get('age')) > 0)
    throw new Error('Fresh Phoenix book unavailable.');
  const row = await response.json();
  const receivedAt = Date.now();
  const book =
    row.symbol === symbol &&
    row.bypassExecutionBand !== true &&
    parseBookSnapshot({
      ...row,
      transport: 'http',
      timestamp: null,
      slotIndex: null,
      requestedAt,
    });
  if (
    !book ||
    receivedAt - requestedAt > 1000 ||
    !book.bids.length ||
    !book.asks.length ||
    book.bids[0][0] >= book.asks[0][0]
  )
    throw new Error('No fresh two-sided book inside the one-second cutoff.');
  return { book, receivedAt };
}
