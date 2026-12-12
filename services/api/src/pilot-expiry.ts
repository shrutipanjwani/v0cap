import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { document, sha256 } from '@market-reps/execution';
import { publishBlind, type Prediction } from './blind-maker.ts';
import { recordedTerms, type Score } from './blind-maker-score.ts';
import { capturePhoenixAccountHistory, importPhoenixAccountHistory } from './phoenix-account-history.ts';
import type { createPilotVenue } from './phoenix-pilot-venue.ts';
import type { Signature } from '@solana/kit';

type Venue = Awaited<ReturnType<typeof createPilotVenue>>;
type Evidence = { kind: 'expired-unplaced'; signature: string; lastValidHeight: string; finalHeight: string;
  accountSlot: number; position: string; trader: string; recording: Awaited<ReturnType<typeof capturePhoenixAccountHistory>> };

async function verify(folder: string, receipt: Evidence) {
  const approved = await recordedTerms(folder);
  const { terms } = approved;
  assert.equal(receipt.kind, 'expired-unplaced');
  assert.equal(receipt.signature, terms.signature);
  const db = new DatabaseSync(join(folder, 'approved-dispatches.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT payload ->> '$.lastValidBlockHeight' AS height FROM approved_dispatches WHERE kind = 'place'").get()?.height, receipt.lastValidHeight);
  } finally { db.close(); }
  assert.ok(BigInt(receipt.finalHeight) > BigInt(receipt.lastValidHeight));
  assert.equal(receipt.position, '0');
  assert.ok(BigInt(receipt.accountSlot) > BigInt(terms.lastValidSlot));
  assert.equal(receipt.recording.scope.trader, receipt.trader);
  assert.equal(receipt.recording.scope.traderPdaIndex, 0);
  assert.equal(receipt.recording.scope.subaccountIndex, 0);
  const endAt = receipt.recording.scope.endAt;
  assert.ok(endAt >= terms.submittedAt);
  const scope = { market: approved.market, baseLotsDecimals: terms.rules.baseLotsDecimals, startAt: approved.startAt, endAt,
    inputSha256: approved.inputSha256, quoteLifecycleSha256: sha256(document(terms.intents)) };
  const { history } = importPhoenixAccountHistory(receipt.recording, scope, terms.intents);
  assert.equal(history.matchedOrderRows, 0);
  assert.deepEqual(history.issues, []);
  return receipt;
}

export async function readPilotExpiry(folder: string) {
  let raw: string;
  try { raw = await readFile(join(folder, 'placement-expiry.json'), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  return verify(folder, JSON.parse(raw));
}

export async function confirmPilotExpiry(folder: string, venue: Venue, lastValidHeight: string) {
  const approved = await recordedTerms(folder);
  const { terms } = approved;
  const finalHeight = await venue.finalBlockHeight();
  if (finalHeight <= BigInt(lastValidHeight)) throw new Error('Waiting for finalized placement expiry.');
  const account = await venue.reviewAccount(0n, BigInt(terms.lastValidSlot) + 1n, 0n);
  const scope = { market: approved.market, baseLotsDecimals: terms.rules.baseLotsDecimals, startAt: approved.startAt, endAt: Date.now(),
    inputSha256: approved.inputSha256, quoteLifecycleSha256: sha256(document(terms.intents)) };
  const recording = await capturePhoenixAccountHistory(scope, { trader: venue.trader, traderPdaIndex: 0, subaccountIndex: 0 });
  if (await venue.status(terms.signature as Signature)) throw new Error('Placement became visible. Rechecking its execution.');
  const receipt = await verify(folder, { kind: 'expired-unplaced', signature: terms.signature, finalHeight: String(finalHeight),
    lastValidHeight, accountSlot: account.accountSlot, position: account.positionBaseLots, trader: venue.trader, recording });
  await publishBlind(join(folder, 'placement-expiry.json'), receipt);
  return receipt;
}

export function scoreExpiredPlacement(prediction: Prediction, receipt: Evidence): Score {
  assert.equal(receipt.signature, prediction.terms.signature);
  return { cohort: prediction.terms.cohort, lock: prediction.terms.lock, signature: receipt.signature,
    submittedAt: prediction.terms.submittedAt, predictionSha256: sha256(document(prediction)), historySha256: sha256(document(receipt.recording)),
    quotes: prediction.quotes.map(quote => ({ id: quote.id, side: quote.side, actualLots: 0, actualFirstMs: null, bookAgeAtAckMs: null,
      models: quote.models.map(model => ({ ...model, gaps: [...model.gaps, 'placement-expired-before-acknowledgment'],
        verdict: 'excluded', lotError: null, fillTimeErrorMs: null })) })) };
}
