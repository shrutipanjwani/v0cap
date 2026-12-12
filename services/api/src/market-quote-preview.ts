import { createOrderJournal } from '@market-reps/execution';
import { isPhoenixSymbol, parseBookSnapshot, pilotLimits } from '@market-reps/execution/phoenix';
import { fetchPhoenixMarketRules, phoenixBookSnapshot } from '@market-reps/execution/phoenix/tape';
import { nextMakerPilotQuotes } from './pilot-order-journal.ts';
import { pilotMarketUnits, pilotOrderPackets } from './phoenix-pilot-orders.ts';

export async function marketQuotePreview(symbol: string) {
  if (!isPhoenixSymbol(symbol)) throw new Error('Unknown market.');
  const rules = await fetchPhoenixMarketRules(symbol);
  if (!('isolatedOnly' in rules) || rules.isolatedOnly !== false) throw new Error('This rehearsal requires a cross-margin market.');
  const requestedAt = Date.now();
  const response = await fetch(phoenixBookSnapshot(symbol), { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(1000) });
  if (!response.ok || Number(response.headers.get('age')) > 0) throw new Error('Fresh Phoenix book unavailable.');
  const row = await response.json();
  const receivedAt = Date.now();
  const book = row.symbol === symbol && row.bypassExecutionBand !== true && parseBookSnapshot({
    ...row, transport: 'http', timestamp: null, slotIndex: null, requestedAt,
  });
  if (!book || receivedAt - requestedAt > 1000 || !book.bids.length || !book.asks.length || book.bids[0][0] >= book.asks[0][0])
    throw new Error('No fresh two-sided book inside the one-second cutoff.');
  const { tick, scale } = pilotMarketUnits(rules);
  const intents = nextMakerPilotQuotes(createOrderJournal(), book, tick, 'paper-preview:' + symbol, receivedAt);
  pilotOrderPackets(intents, rules, BigInt(book.slot + pilotLimits.orderLifetimeSlots));
  const cost = Math.max(...intents.map(intent => Number(intent.limitPriceQuoteLotsPerSol) / 1e6 / Number(scale)));
  return { market: symbol + '-PERP', baseUnits: 1 / Number(scale), largestQuoteUsd: cost,
    capUsd: Number(pilotLimits.maxQuoteNotionalUsdc), receivedAt, slot: book.slot };
}
