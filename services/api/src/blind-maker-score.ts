import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { document, sha256 } from '@market-reps/execution';
import { criteria, methods, blindVersion, type BlindTerms, type Prediction } from './blind-maker.ts';
import { importPhoenixAccountHistory } from './phoenix-account-history.ts';
import { reconcileMakerOrders } from './phoenix-order-reconciliation.ts';
import { pilotEntryBook, readCalibrationBooks } from './maker-pilot-model.ts';

export async function recordedTerms(folder: string) {
  const db = new DatabaseSync(join(folder, 'approved-dispatches.sqlite'), { readOnly: true });
  try {
    const row = db.prepare(`SELECT payload ->> '$.signature' AS signature, payload ->> '$.data.capture' AS capture,
      payload ->> '$.data.intents' AS intents, payload ->> '$.data.rules' AS rules, payload ->> '$.data.entry' AS entry,
      payload ->> '$.data.startAt' AS startAt, payload ->> '$.data.lastValidSlot' AS expiry,
      payload ->> '$.data.submittedAt' AS submitted, payload ->> '$.data.blindLock' AS lock
      FROM approved_dispatches WHERE kind = 'place'`).get();
    assert.ok(row, 'A wallet-approved placement is required.');
    const rules = JSON.parse(String(row.rules));
    assert.equal(rules.symbol, 'SOL');
    assert.equal(rules.baseLotsDecimals, 2);
    assert.match(String(row.capture), /^[0-9a-f-]{36}$/);
    const terms: BlindTerms = { signature: String(row.signature), capture: String(row.capture), intents: JSON.parse(String(row.intents)),
      rules: { baseLotsDecimals: rules.baseLotsDecimals, tickSize: rules.tickSize }, lastValidSlot: String(row.expiry),
      submittedAt: Number(row.submitted), lock: row.lock === null ? await blindVersion() : String(row.lock),
      cohort: row.lock === null ? 'development' : 'prospective' };
    return { terms, market: rules.marketPubkey as string, startAt: Number(row.startAt), inputSha256: sha256(document(JSON.parse(String(row.entry)))) };
  } finally { db.close(); }
}

export async function scoreRound(folder: string, prediction: Prediction) {
  const approved = await recordedTerms(folder);
  const { terms } = approved;
  assert.deepEqual(prediction.terms, terms);
  const saved = JSON.parse(await readFile(join(folder, 'calibration.json'), 'utf8'));
  assert.equal(saved.placementSignature, terms.signature);
  assert.match(saved.historySha256, /^[0-9a-f]{64}$/);
  assert.equal(saved.historyFile, 'account-history-' + saved.historySha256 + '.json');
  const raw = await readFile(join(folder, saved.historyFile), 'utf8');
  assert.equal(sha256(raw), saved.historySha256);
  const history = JSON.parse(raw);
  const scope = { market: approved.market, baseLotsDecimals: terms.rules.baseLotsDecimals, startAt: approved.startAt,
    endAt: history.scope.endAt as number, inputSha256: approved.inputSha256, quoteLifecycleSha256: sha256(document(terms.intents)) };
  const life = [...terms.intents, ...terms.intents.map(i => ({ kind: 'paper-ended' as const, at: scope.endAt, clientOrderId: i.clientOrderId, reason: 'pilot-observation' }))];
  const report = reconcileMakerOrders(life, importPhoenixAccountHistory(history, scope, life).evidence);
  assert.deepEqual(report, saved.report);
  const books = await readCalibrationBooks(join(folder, terms.capture, 'book.ndjson'));
  type Receipt = { kind: string; capture: string; slot: string; receivedAt: number; orders: { orderSequenceNumber: string; change: string }[] };
  const receipts: Receipt[] = (await readFile(join(folder, 'account-events.ndjson'), 'utf8')).trim().split('\n')
    .map(line => JSON.parse(line)).filter(row => row.kind === 'trader-frame' && row.capture === terms.capture);
  const quotes = prediction.quotes.map(quote => {
    const actual = report.orders.find(o => o.clientOrderId === quote.id)?.observed;
    assert.ok(actual?.acknowledgement && ['filled', 'cancelled'].includes(actual.status) && ['0', '1'].includes(actual.filledBaseLots ?? ''));
    const lots = Number(actual.filledBaseLots);
    const firstAt = actual.fills[0]?.venueAt;
    const actualFirstMs = firstAt == null ? null : firstAt - Math.floor(prediction.openAt / 1000) * 1000;
    const earlyRelease = actual.cancellationVenueAt != null && prediction.earliestExpirySecond !== null &&
      actual.cancellationVenueAt < prediction.earliestExpirySecond;
    const slot = actual.acknowledgement.slot;
    const receipt = receipts.find(row => Number(row.slot) === slot && row.orders.some(order =>
      order.orderSequenceNumber === actual.orderSequenceNumber && order.change !== 'closed'));
    const { bookAgeMs } = pilotEntryBook(books, receipt?.receivedAt ?? null, slot);
    return { id: quote.id, side: quote.side, actualLots: lots, actualFirstMs, bookAgeAtAckMs: bookAgeMs, models: quote.models.map(model => {
      const gaps = [...model.gaps];
      if (bookAgeMs === null || bookAgeMs > criteria.maxBookAgeMs) gaps.push('missing-or-stale-book-at-actual-ack');
      if (saved.cancelSignature || earlyRelease) gaps.push('actual-quote-lifetime-shortened-or-manually-cancelled');
      const verdict = gaps.length || model.lower === null || model.upper === null ? 'excluded' :
        model.lower !== model.upper ? 'inconclusive' : model.lower === '1' ? 'fill' : 'no-fill';
      const definite = verdict === 'fill' || verdict === 'no-fill';
      const fillTimeErrorMs = verdict === 'fill' && actualFirstMs !== null && model.earliestFillMs !== null && model.earliestFillMs === model.latestFillMs ?
        model.earliestFillMs - actualFirstMs : null;
      return { ...model, gaps, verdict, lotError: definite ? Number(model.lower) - lots : null, fillTimeErrorMs };
    }) };
  });
  return { cohort: terms.cohort, lock: terms.lock, signature: terms.signature, submittedAt: terms.submittedAt,
    predictionSha256: sha256(document(prediction)), historySha256: saved.historySha256, quotes };
}

export type Score = Awaited<ReturnType<typeof scoreRound>>;

export function summarize(scores: Score[]) {
  assert.equal(new Set(scores.map(s => s.signature)).size, scores.length, 'Duplicate placement in scoring set.');
  assert.ok(new Set(scores.map(s => s.lock)).size <= 1, 'Different model versions require separate reports.');
  assert.ok(new Set(scores.map(s => s.cohort)).size <= 1, 'Development and prospective rounds require separate reports.');
  const days = new Map<string, Score>();
  for (const score of [...scores].sort((a, b) => a.submittedAt - b.submittedAt || a.signature.localeCompare(b.signature))) {
    const day = new Date(score.submittedAt).toISOString().slice(0, 10);
    if (!days.has(day)) days.set(day, score);
  }
  const results = methods.map(method => {
    function counts(runs: Score[]) {
      let eligible = 0, calls = 0, predicted = 0, actual = 0, matched = 0, missed = 0, abstainedOnFill = 0;
      const timingErrors: number[] = [];
      for (const run of runs) for (const quote of run.quotes) {
        const model = quote.models.find(m => m.method === method)!;
        if (model.verdict === 'excluded') continue;
        eligible++;
        actual += quote.actualLots;
        if (model.verdict === 'inconclusive') { abstainedOnFill += quote.actualLots; continue; }
        calls++;
        if (model.verdict === 'fill') { predicted++; matched += quote.actualLots; }
        else missed += quote.actualLots;
        if (model.fillTimeErrorMs !== null) timingErrors.push(Math.abs(model.fillTimeErrorMs));
      }
      return { eligible, excluded: runs.length * 2 - eligible, definite: calls, inconclusive: eligible - calls,
        predicted, actual, matched, observedNoFill: eligible - actual, invented: predicted - matched, missed, abstainedOnFill,
        meanAbsoluteLotErrorOnDefiniteCalls: calls ? (predicted - matched + missed) / calls : null,
        fillPrecision: predicted ? matched / predicted : null, fillRecall: actual ? matched / actual : null,
        definiteCoverage: runs.length ? calls / (2 * runs.length) : null,
        meanAbsoluteTimingErrorMs: timingErrors.length ? timingErrors.reduce((a,b) => a+b, 0) / timingErrors.length : null,
        timingPairs: timingErrors.length };
    }
    const daily = counts([...days.values()]);
    const penalty = days.size ? Math.sqrt(2 * days.size * Math.log(3 * days.size * (days.size + 1) / criteria.familyErrorProbability)) : 0;
    const lower = (success: number, total: number) => total ? Math.max(0, (success - penalty) / total) : null;
    const lowerBounds = { precision: lower(daily.matched, daily.predicted), recall: lower(daily.matched, daily.actual),
      coverage: lower(daily.definite, days.size * 2) };
    const passes = scores[0]?.cohort === 'prospective' && method === criteria.primaryModel &&
      (lowerBounds.precision ?? 0) >= criteria.minimumPrecision && (lowerBounds.recall ?? 0) >= criteria.minimumRecall &&
      (lowerBounds.coverage ?? 0) >= criteria.minimumDefiniteCoverage;
    return { method, allRounds: counts(scores), firstPairPerUtcDay: daily, lowerBounds, passes };
  });
  return { rounds: scores.length, utcDays: days.size, results };
}
