import { readFile } from 'node:fs/promises';
import type { SpotFlowEvidence } from '@market-reps/arena-contract';
import { spotPools } from './spot-trades.ts';
import type { ChainVerification, StreamReceipt, VerifiedSpotEnd, VerifiedSpotGap, VerifiedSpotHeader } from './verified-spot.ts';

type Verified = Extract<ChainVerification, { status: 'verified' }>;
type Receipt = StreamReceipt & { verified?: Verified; availableAt?: number };

export async function loadForwardSpot(path: string) {
  const raw = await readFile(path, 'utf8');
  const [header, ...rows] = raw.trimEnd().split('\n').map(line => JSON.parse(line)) as [VerifiedSpotHeader, ...(StreamReceipt | ChainVerification | VerifiedSpotGap | VerifiedSpotEnd)[]];
  const end = rows.pop();
  if (header?.kind !== 'header' || header.format !== 'coingecko-sol-stream-v1' || JSON.stringify(header.pools) !== JSON.stringify(spotPools) ||
      !Number.isSafeInteger(header.startedAt) || end?.kind !== 'end' || !Number.isSafeInteger(end.streamEndedAt) || end.streamEndedAt < header.startedAt) {
    throw new Error('The verified spot tape is incomplete or unsupported.');
  }
  const streamEndedAt = end.streamEndedAt;
  const receipts: Receipt[] = [];
  const checked = new Map<string, ChainVerification>();
  const pools = new Set<string>(spotPools.map(pool => pool.address));
  const firstReceipt = new Map<string, number>();
  const gaps: VerifiedSpotGap[] = [];
  const receiptKey = (tx: string, pool?: string) => pool ? `${pool}:${tx}` : tx;
  let previousReceipt = header.startedAt;
  for (const row of rows) {
    if (row.kind === 'trade') {
      if (!pools.has(row.pool) || typeof row.tx !== 'string' || !row.tx || (row.side !== 'buy' && row.side !== 'sell') ||
          !Number.isFinite(row.usd) || row.usd <= 0 || !Number.isSafeInteger(row.receivedAt) || row.receivedAt < previousReceipt || row.receivedAt > end.streamEndedAt ||
          !Number.isSafeInteger(row.providerAt) || row.providerAt <= 0 || !Number.isSafeInteger(row.sourceSlot) || row.sourceSlot <= 0) throw new Error('Invalid recorded trade receipt.');
      receipts.push(row);
      const key = receiptKey(row.tx, row.pool);
      if (!firstReceipt.has(row.tx)) firstReceipt.set(row.tx, row.receivedAt);
      if (!firstReceipt.has(key)) firstReceipt.set(key, row.receivedAt);
      previousReceipt = row.receivedAt;
    } else if (row.kind === 'verification') {
      const key = receiptKey(row.tx, row.pool);
      const observedAt = firstReceipt.get(key);
      if (observedAt === undefined || checked.has(key) || !Number.isSafeInteger(row.verifiedAt) || row.verifiedAt < observedAt ||
          (row.pool !== undefined && !pools.has(row.pool)) ||
          (row.status !== 'verified' && row.status !== 'unavailable') || (row.status === 'verified' &&
          (!Number.isSafeInteger(row.slot) || row.slot <= 0 || !Number.isSafeInteger(row.eventAt) || row.eventAt <= 0 ||
           !Array.isArray(row.pools) || row.pools.some(pool => !pools.has(pool) || (row.pool !== undefined && pool !== row.pool))))) throw new Error('Invalid trade verification record.');
      checked.set(key, row);
    } else if (row.kind === 'gap') {
      if (!Number.isSafeInteger(row.startAt) || !Number.isSafeInteger(row.endAt) || row.startAt < (gaps.at(-1)?.endAt ?? header.startedAt) ||
          row.endAt < row.startAt || row.endAt > streamEndedAt) throw new Error('Invalid CoinGecko connection gap.');
      gaps.push(row);
    } else throw new Error('Unexpected stream record.');
  }
  for (const receipt of receipts) {
    const verification = checked.get(receiptKey(receipt.tx, receipt.pool)) ?? checked.get(receipt.tx);
    if (verification?.status !== 'verified' || verification.slot !== receipt.sourceSlot || !verification.pools.includes(receipt.pool)) continue;
    receipt.verified = verification;
    receipt.availableAt = Math.max(verification.verifiedAt, receipt.receivedAt);
  }

  function flowAt(at: number, windowMs: number): SpotFlowEvidence[] {
    const begin = at - windowMs;
    const available = receipts.flatMap(row => row.verified && row.availableAt !== undefined && row.availableAt < at && row.verified.eventAt <= at
      ? [{ ...row, eventAt: row.verified.eventAt }] : []);
    const window = available.filter(row => row.eventAt > begin);
    const byTx = new Map<string, Set<string>>();
    for (const row of window) {
      const venues = byTx.get(row.tx) ?? new Set<string>();
      venues.add(row.pool);
      byTx.set(row.tx, venues);
    }
    return spotPools.map(({ address }) => {
      const observed = receipts.filter(row => row.pool === address && row.receivedAt < at);
      const local = available.filter(row => row.pool === address);
      const lastTradeAt = local.length ? Math.max(...local.map(row => row.eventAt)) : null;
      const blank: SpotFlowEvidence = { pool: address, receivedAt: observed.at(-1)?.receivedAt ?? null, lastTradeAt, status: 'unavailable', tradeCount: null, buyShare: null, volumeUsd: null };
      if (!local.length || at > streamEndedAt) return blank;
      if (!observed.some(row => row.receivedAt <= begin) || gaps.some(gap => gap.startAt < at && gap.endAt > begin)) return { ...blank, status: 'window-uncovered' };
      const recent = observed.filter(row => row.receivedAt > begin);
      const confirmedCoverage = recent.filter(row => row.availableAt !== undefined && row.availableAt < at).length;
      if (recent.length && confirmedCoverage / recent.length < 0.8) return { ...blank, status: 'verification-incomplete' };
      if (lastTradeAt === null || lastTradeAt <= begin) return { ...blank, status: 'stale-trades' };
      const clean = window.filter(row => row.pool === address && byTx.get(row.tx)?.size === 1);
      const volumeUsd = clean.reduce((sum, row) => sum + row.usd, 0);
      const buyUsd = clean.reduce((sum, row) => sum + (row.side === 'buy' ? row.usd : 0), 0);
      return { ...blank, status: 'usable', tradeCount: clean.length, volumeUsd, buyShare: volumeUsd > 0 ? buyUsd / volumeUsd : 0 };
    });
  }

  return { raw, startAt: header.startedAt, endAt: end.streamEndedAt, flowAt, stats: {
    received: receipts.length, verified: receipts.filter(row => row.verified).length,
    availableBeforeStreamEnd: receipts.filter(row => row.availableAt !== undefined && row.availableAt <= end.streamEndedAt).length,
  } };
}
