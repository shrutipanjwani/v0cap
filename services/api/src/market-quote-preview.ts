import { createOrderJournal } from '@market-reps/execution';
import { isPhoenixSymbol, pilotLimits } from '@market-reps/execution/phoenix';
import { fetchPhoenixMarketRules } from '@market-reps/execution/phoenix/tape';
import { readPhoenixBook } from './phoenix-book.ts';
import { nextMakerPilotQuotes } from './pilot-order-journal.ts';
import { pilotMarketUnits, pilotOrderPackets } from './phoenix-pilot-orders.ts';

export async function marketQuotePreview(symbol: string) {
  if (!isPhoenixSymbol(symbol)) throw new Error('Unknown market.');
  const rules = await fetchPhoenixMarketRules(symbol);
  if (!('isolatedOnly' in rules) || rules.isolatedOnly !== false) throw new Error('This rehearsal requires a cross-margin market.');
  const { book, receivedAt } = await readPhoenixBook(symbol);
  const { tick, scale } = pilotMarketUnits(rules);
  const intents = nextMakerPilotQuotes(createOrderJournal(), book, tick, 'paper-preview:' + symbol, receivedAt);
  pilotOrderPackets(intents, rules, BigInt(book.slot + pilotLimits.orderLifetimeSlots));
  const cost = Math.max(...intents.map(intent => Number(intent.limitPriceQuoteLotsPerSol) / 1e6 / Number(scale)));
  return { market: symbol + '-PERP', baseUnits: 1 / Number(scale), largestQuoteUsd: cost,
    capUsd: Number(pilotLimits.maxQuoteNotionalUsdc), receivedAt, slot: book.slot };
}
