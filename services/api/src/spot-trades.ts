export const spotPools = [
  { address: '3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv', venue: 'Raydium' },
  { address: 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE', venue: 'Orca' },
] as const;

const solMint = 'So11111111111111111111111111111111111111112';
const usdcMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

export type SpotTrade = { id: string; tx: string; eventAt: number; side: 'buy' | 'sell'; usd: number };
export type SpotPoll = {
  kind: 'spot-poll';
  pool: string;
  receivedAt: number;
} & ({ status: 'ok'; trades: SpotTrade[] } | { status: 'unavailable'; reason: 'source-error' | 'budget' });
export type SpotTapeHeader = { kind: 'header'; format: 'coingecko-sol-flow-v1'; source: 'CoinGecko'; startedAt: number; intervalMs: number; pools: typeof spotPools };
export type SpotTapeEnd = { kind: 'end'; endedAt: number };

type ProviderTrade = { id: string; attributes: {
  tx_hash: string; block_timestamp: string; volume_in_usd: string; from_token_address: string; to_token_address: string; is_anomalous?: boolean;
} };

export async function collectPoolTrades(pool: string, key: string, signal: AbortSignal): Promise<SpotPoll> {
  try {
    const url = `https://pro-api.coingecko.com/api/v3/onchain/networks/solana/pools/${pool}/trades`;
    const response = await fetch(url, { headers: { accept: 'application/json', 'x-cg-pro-api-key': key }, redirect: 'error', signal });
    if (!response.ok) throw new Error('Spot trades unavailable.');
    const { data } = await response.json() as { data: ProviderTrade[] };
    const receivedAt = Date.now();
    if (!Array.isArray(data) || data.length > 300) throw new Error('Invalid spot trade page.');
    const seen = new Map<string, SpotTrade>();
    for (const row of data) {
      const trade = row.attributes;
      if (trade.is_anomalous) continue;
      const from = trade.from_token_address;
      const to = trade.to_token_address;
      const side = from === usdcMint && to === solMint ? 'buy' : from === solMint && to === usdcMint ? 'sell' : undefined;
      if (side === undefined) continue;
      const eventAt = Date.parse(trade.block_timestamp);
      const usd = Number(trade.volume_in_usd);
      if (!row.id || !trade.tx_hash || !Number.isSafeInteger(eventAt) || eventAt <= 0 || eventAt > receivedAt || !Number.isFinite(usd) || usd <= 0) {
        throw new Error('Invalid SOL spot trade.');
      }
      seen.set(row.id, { id: row.id, tx: trade.tx_hash, eventAt, side, usd });
    }
    const trades = [...seen.values()].sort((left, right) => left.eventAt - right.eventAt || left.id.localeCompare(right.id));
    return { kind: 'spot-poll', pool, receivedAt, status: 'ok', trades };
  } catch {
    return { kind: 'spot-poll', pool, receivedAt: Date.now(), status: 'unavailable', reason: 'source-error' };
  }
}
