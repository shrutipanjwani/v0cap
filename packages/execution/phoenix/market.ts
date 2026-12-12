export type BookLevel = [price: number, quantity: number];

export function isPhoenixSymbol(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,23}$/.test(value);
}

export function isBookSide(value: unknown): value is BookLevel[] {
  return Array.isArray(value) && value.every(level => Array.isArray(level) && level.length === 2 &&
    level.every(field => Number.isFinite(field) && field > 0));
}

export type BookSnapshot = {
  slot: number;
  bids: BookLevel[];
  asks: BookLevel[];
} & ({ timestamp: number; slotIndex: number; transport?: undefined } |
  { timestamp: null; slotIndex: null; transport: 'http'; requestedAt: number });

function isInteger(value: unknown, minimum = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;
}

export function parseBookSnapshot(value: Record<string, unknown>): BookSnapshot | undefined {
  const { timestamp, slot, slotIndex, bids, asks, transport, requestedAt } = value;
  if (!isInteger(slot, 1) || !isBookSide(bids) || !isBookSide(asks)) return;
  if (bids.some(([price], index) => index > 0 && price >= bids[index - 1][0]) ||
      asks.some(([price], index) => index > 0 && price <= asks[index - 1][0]) ||
      (bids.length > 0 && asks.length > 0 && bids[0][0] > asks[0][0])) return;
  if (transport === 'http' && timestamp === null && slotIndex === null && isInteger(requestedAt, 1)) {
    return { timestamp, slot, slotIndex, bids, asks, transport, requestedAt };
  }
  if (transport === undefined && isInteger(timestamp, 1) && isInteger(slotIndex)) return { timestamp, slot, slotIndex, bids, asks };
}

export type PhoenixPrint = { eventAt: number; signature: string; takerBase: number; takerQuote: number; instruction: string };
export type PhoenixMarketUnits = { tickSize: number; baseLotsDecimals: number };
export type PhoenixMakerRules = PhoenixMarketUnits & { symbol: string };
