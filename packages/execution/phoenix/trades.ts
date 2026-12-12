import type { PhoenixPrint } from './market.ts';

const voluntaryOrders = new Set(['PlaceMarketOrder', 'PlaceLimitOrder']);

export function normalizePhoenixFill(row: Record<string, unknown>, symbol = 'SOL'): PhoenixPrint {
  const { marketSymbol, baseQty, quoteQty, timestamp, transactionSignature, instructionType } = row;
  const takerBase = typeof baseQty === 'string' ? Number(baseQty) : NaN;
  const takerQuote = typeof quoteQty === 'string' ? Number(quoteQty) : NaN;
  const eventAt = typeof timestamp === 'string' && /^\d{4}-\d\d-\d\dT/.test(timestamp) ? Date.parse(timestamp) : Number(timestamp);
  if (marketSymbol !== symbol || typeof transactionSignature !== 'string' || !transactionSignature || typeof instructionType !== 'string' ||
      !Number.isSafeInteger(eventAt) || eventAt <= 0 || !Number.isFinite(takerBase) || takerBase === 0 || !Number.isFinite(takerQuote) ||
      takerQuote === 0 || Math.sign(takerBase) === Math.sign(takerQuote)) throw new Error('Invalid Phoenix fill.');
  return { eventAt, signature: transactionSignature, takerBase, takerQuote, instruction: instructionType };
}

export function measurePerpFlow(fills: PhoenixPrint[], from: number, receivedAt: number, knownAt = receivedAt) {
  const eligible = fills.filter(fill => fill.eventAt > from && fill.eventAt <= knownAt && voluntaryOrders.has(fill.instruction));
  const volumeUsd = eligible.reduce((sum, fill) => sum + Math.abs(fill.takerQuote), 0);
  const buyUsd = eligible.reduce((sum, fill) => sum + (fill.takerBase > 0 ? Math.abs(fill.takerQuote) : 0), 0);
  return { status: 'usable' as const, receivedAt, tradeCount: eligible.length, volumeUsd, buyShare: volumeUsd ? buyUsd / volumeUsd : 0 };
}
