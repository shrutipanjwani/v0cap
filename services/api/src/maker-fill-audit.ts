import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PHOENIX_PROGRAM_ADDRESS, Side } from '@ellipsis-labs/rise';
import { advanceInnerPath, decodeOrderFilledEvent, decodeSplineFilledEvent, parseEventsFromExecutedInstructions } from '@ellipsis-labs/rise/litesvm';
import type { ExecutedInstruction } from '@ellipsis-labs/rise/litesvm';
import { getBase58Encoder, isAddress } from '@solana/kit';
import type { ReplayMarketRules } from '@market-reps/arena-contract';
import { document, ndjson } from './replay-artifact.ts';

type Instruction = { programIdIndex: number; accounts: number[]; data: string; stackHeight: number | null };
type Transaction = { slot: number; transaction: { signatures: string[]; message: { accountKeys: string[]; instructions: Instruction[] } };
  meta: { err: unknown; loadedAddresses?: { writable: string[]; readonly: string[] };
    innerInstructions: { index: number; instructions: Instruction[] }[] | null } };
type Comparison = { signature: string; side: 'buy' | 'sell'; relation: 'at-price' | 'through';
  observedPriceQuoteLotsPerSol: string; publicBaseLots: string };
type AuditMarket = ReplayMarketRules & { marketPubkey: string };
const endpoint = process.env.MARKET_REPS_SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
const encoder = getBase58Encoder();

async function finalizedTransaction(signature: string) {
  const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error',
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction',
      params: [signature, { encoding: 'json', commitment: 'finalized', maxSupportedTransactionVersion: 1 }] }),
    signal: AbortSignal.timeout(8_000) });
  if (!response.ok) return;
  const { result } = await response.json() as { result?: Transaction | null };
  if (result?.transaction.signatures[0] === signature && result.meta?.err === null) return result;
}

function classifiedFills(tx: Transaction, rules: AuditMarket) {
  const { accountKeys, instructions } = tx.transaction.message;
  const keys = [...accountKeys, ...(tx.meta.loadedAddresses?.writable ?? []), ...(tx.meta.loadedAddresses?.readonly ?? [])];
  const trace: ExecutedInstruction[] = [];
  const marketPaths = new Set<string>();
  function append(ix: Instruction, path: number[]) {
    if (keys[ix.programIdIndex] !== PHOENIX_PROGRAM_ADDRESS) return;
    trace.push({ programAddress: PHOENIX_PROGRAM_ADDRESS, data: Uint8Array.from(encoder.encode(ix.data)), stackPath: path });
    if (ix.accounts.some(index => keys[index] === rules.marketPubkey)) marketPaths.add(path.join('.'));
  }
  for (const [index, ix] of instructions.entries()) {
    append(ix, [index]);
    const path: number[] = [];
    for (const inner of tx.meta.innerInstructions?.find(group => group.index === index)?.instructions ?? []) {
      advanceInnerPath(path, inner.stackHeight);
      append(inner, [index, ...path]);
    }
  }
  const decoded = parseEventsFromExecutedInstructions(trace, PHOENIX_PROGRAM_ADDRESS);
  if (decoded.orphanLogs.length) return;
  const market = decoded.instructions.filter(ix => marketPaths.has(ix.stackPath.join('.')));
  if (market.some(ix => ix.failures.length)) return;
  const fills = new Map<string, { fifo: bigint; spline: bigint }>();
  const tick = BigInt(rules.tickSize) * 10n ** BigInt(rules.baseLotsDecimals);
  for (const instruction of market) for (const event of instruction.events) {
    const fifo = decodeOrderFilledEvent(event);
    const fill = fifo ?? decodeSplineFilledEvent(event);
    if (!fill) continue;
    const key = (fill.side === Side.Bid ? 'buy:' : 'sell:') + String(fill.priceTicks * tick);
    const row = fills.get(key) ?? { fifo: 0n, spline: 0n };
    if (fifo) row.fifo += fill.baseLotsFilled;
    else row.spline += fill.baseLotsFilled;
    fills.set(key, row);
  }
  return fills;
}

try {
  const [folder, ...extra] = process.argv.slice(2);
  if (!folder || extra.length) throw new Error('Usage: npm run maker:audit -- <completed-maker-run-folder>');
  const { rules } = JSON.parse(await readFile(join(folder, 'maker-lock.json'), 'utf8')) as { rules: AuditMarket };
  if (!rules || rules.symbol !== 'SOL' || typeof rules.marketPubkey !== 'string' || !isAddress(rules.marketPubkey)) {
    throw new Error('The maker lock must identify the Phoenix SOL market account.');
  }
  const text = (await readFile(join(folder, 'public-fill-comparison.ndjson'), 'utf8')).trim();
  const trades = text ? text.split('\n').map(line => JSON.parse(line) as Comparison) : [];
  const groups = new Map<string, Comparison[]>();
  for (const trade of trades) {
    const entries = groups.get(trade.signature) ?? [];
    entries.push(trade);
    groups.set(trade.signature, entries);
  }
  let matched = 0;
  let fifoLots = 0n;
  let splineLots = 0n;
  let atPriceFifoLots = 0n;
  let atPriceSplineLots = 0n;
  const details = [];
  for (const [signature, entries] of groups) {
    const tx = await finalizedTransaction(signature).catch(() => undefined);
    const fills = tx && classifiedFills(tx, rules);
    if (!tx || !fills) {
      details.push({ signature, status: 'unavailable' });
      continue;
    }
    const volumes = new Map<string, { lots: bigint; atPrice: boolean }>();
    for (const entry of entries) {
      const key = entry.side + ':' + entry.observedPriceQuoteLotsPerSol;
      const group = volumes.get(key) ?? { lots: 0n, atPrice: true };
      group.lots += BigInt(entry.publicBaseLots);
      group.atPrice &&= entry.relation === 'at-price';
      volumes.set(key, group);
    }
    for (const [key, group] of volumes) {
      const fill = fills.get(key);
      if (!fill || fill.fifo + fill.spline !== group.lots) {
        details.push({ signature, slot: tx.slot, key, status: 'volume-unreconciled', publicBaseLots: String(group.lots),
          onchainBaseLots: fill ? String(fill.fifo + fill.spline) : null });
        continue;
      }
      matched++;
      fifoLots += fill.fifo;
      splineLots += fill.spline;
      if (group.atPrice) { atPriceFifoLots += fill.fifo; atPriceSplineLots += fill.spline; }
      details.push({ signature, slot: tx.slot, key, status: 'verified', atPaperPrice: group.atPrice,
        publicBaseLots: String(group.lots), fifoBaseLots: String(fill.fifo), splineBaseLots: String(fill.spline) });
    }
  }
  const report = { observation: 'finalized-public-transaction-liquidity', publicTransactions: groups.size, matchedPriceSideGroups: matched,
    fifoBaseLots: String(fifoLots), splineBaseLots: String(splineLots), atPriceFifoBaseLots: String(atPriceFifoLots),
    atPriceSplineBaseLots: String(atPriceSplineLots) };
  await writeFile(join(folder, 'onchain-fill-audit.ndjson'), ndjson(details), { flag: 'wx', mode: 0o600, flush: true });
  await writeFile(join(folder, 'onchain-fill-audit.json'), document(report), { flag: 'wx', mode: 0o600, flush: true });
  console.log(JSON.stringify(report));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Phoenix maker fill audit failed.');
  process.exitCode = 1;
}
