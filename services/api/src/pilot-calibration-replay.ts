import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { document, sha256 } from '@market-reps/execution';
import type { PhoenixMarketUnits } from '@market-reps/execution/phoenix';
import { loadPhoenixLiveFills } from '@market-reps/execution/phoenix/tape';
import { comparePilotQueues, readCalibrationBooks } from './maker-pilot-model.ts';
import { importPhoenixAccountHistory } from './phoenix-account-history.ts';
import { reconcileMakerOrders } from './phoenix-order-reconciliation.ts';
import type { PilotIntent } from './phoenix-pilot-venue.ts';

type Placement = { capture: string; intents: PilotIntent[]; entry: unknown; startAt: number; rules: PhoenixMarketUnits & { marketPubkey: string } };
type AccountFrame = { kind: string; capture: string; slot: string; receivedAt: number; orders: { orderSequenceNumber: string; change: string }[] };

async function replayRound(folder: string, round: number) {
  const path = (name: string) => join(folder, name);
  const raw = await readFile(path('calibration.json'), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (raw === undefined) return { round, status: 'awaiting-reconciliation' as const, quotes: [] };
  const saved = JSON.parse(raw);
  assert.match(saved.historySha256, /^[0-9a-f]{64}$/);
  assert.equal(saved.historyFile, 'account-history-' + saved.historySha256 + '.json');
  const historyText = await readFile(path(saved.historyFile), 'utf8');
  assert.equal(sha256(historyText), saved.historySha256);
  const history = JSON.parse(historyText);
  const db = new DatabaseSync(path('approved-dispatches.sqlite'), { readOnly: true });
  let placed: Placement;
  try {
    const row = db.prepare(`SELECT
      json_extract(payload, '$.signature') AS signature,
      json_extract(payload, '$.data.capture') AS capture,
      json_extract(payload, '$.data.intents') AS intents,
      json_extract(payload, '$.data.rules') AS rules,
      json_extract(payload, '$.data.entry') AS entry,
      json_extract(payload, '$.data.startAt') AS startAt
      FROM approved_dispatches WHERE kind = 'place'`).get();
    assert.ok(row);
    assert.equal(row.signature, saved.placementSignature);
    placed = { capture: String(row.capture), intents: JSON.parse(String(row.intents)), entry: JSON.parse(String(row.entry)),
      startAt: Number(row.startAt), rules: JSON.parse(String(row.rules)) };
  } finally { db.close(); }
  assert.match(placed.capture, /^[0-9a-f-]{36}$/);
  const endAt = history.scope.endAt;
  const scope = { market: placed.rules.marketPubkey, baseLotsDecimals: placed.rules.baseLotsDecimals, startAt: placed.startAt, endAt,
    inputSha256: sha256(document(placed.entry)), quoteLifecycleSha256: sha256(document(placed.intents)) };
  const life = [...placed.intents, ...placed.intents.map(row => ({ kind: 'paper-ended' as const, at: endAt, clientOrderId: row.clientOrderId, reason: 'pilot-observation' }))];
  const report = reconcileMakerOrders(life, importPhoenixAccountHistory(history, scope, life).evidence);
  assert.deepEqual(report, saved.report);
  const [books, tape, journal] = await Promise.all([readCalibrationBooks(path(join(placed.capture, 'book.ndjson'))),
    loadPhoenixLiveFills(path(join(placed.capture, 'fills.ndjson'))), readFile(path('account-events.ndjson'), 'utf8')]);
  const frames = journal.trim().split('\n').map(line => JSON.parse(line) as AccountFrame).filter(row => row.kind === 'trader-frame' && row.capture === placed.capture);
  const quotes = report.orders.map(order => {
    const seen = order.observed;
    const ack = seen.acknowledgement;
    const closeAt = seen.cancellationVenueAt ?? seen.fills.at(-1)?.venueAt;
    assert.ok(ack && seen.acknowledgementVenueAt && closeAt);
    const receipt = frames.find(frame => Number(frame.slot) === ack.slot &&
      frame.orders.some(row => row.orderSequenceNumber === seen.orderSequenceNumber && row.change !== 'closed'));
    const result = comparePilotQueues(order, placed.rules, books, tape?.frames ?? [], { openAt: seen.acknowledgementVenueAt, closeAt,
      ackSlot: ack.slot, ackReceivedAt: receipt?.receivedAt ?? null, actualLots: seen.filledBaseLots, firstVenueFillAt: seen.fills[0]?.venueAt ?? null });
    const original = saved.calibration.find((row: { clientOrderId: string }) => row.clientOrderId === order.clientOrderId);
    assert.ok(original);
    if (original.method === result.method) {
      for (const key of ['eligible', 'gaps', 'modeledFillLowerBaseLots', 'modeledFillUpperBaseLots', 'actualFirstFillMs',
        'optimisticFirstFillMs', 'conservativeFirstFillMs'] as const) assert.deepEqual(result[key], original[key]);
    }
    return { ...result, recordedMethod: original.method, recordedLowerBaseLots: original.modeledFillLowerBaseLots,
      recordedUpperBaseLots: original.modeledFillUpperBaseLots };
  });
  return { round, status: 'replayed' as const, historySha256: saved.historySha256, intentSha256: scope.quoteLifecycleSha256,
    booksSha256: sha256(document(books)), fillsSha256: tape ? sha256(tape.raw) : null,
    placementSignature: saved.placementSignature, quotes };
}

const [walletFolder, ...extra] = process.argv.slice(2);
if (!walletFolder || extra.length) throw new Error('Supply one saved pilot wallet directory.');
const rounds = [1, ...(await readdir(walletFolder, { withFileTypes: true })).filter(row => row.isDirectory() && /^round-([2-9]|[1-9]\d+)$/.test(row.name))
  .map(row => Number(row.name.slice(6))).sort((a, b) => a - b)];
const report = [];
for (const round of rounds) report.push(await replayRound(round === 1 ? walletFolder : join(walletFolder, 'round-' + round), round));
const quotes = report.flatMap(row => row.quotes);
console.log(document({ analysis: 'retrospective-maker-queue-sensitivity-v1', completedRounds: report.filter(row => row.status === 'replayed').length,
  eligibleRounds: report.filter(row => row.quotes.some(quote => quote.eligible)).length,
  eligibleQuotes: quotes.filter(row => row.eligible).length, totalQuotes: quotes.length, rounds: report }).trimEnd());
