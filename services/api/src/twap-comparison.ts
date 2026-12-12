import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { document, sha256, type DirectionalIntent } from '@market-reps/execution';
import { openPaperTwap, type ExecutionFrame, type PaperParent } from '@market-reps/execution/phoenix';
import { describeLabRule, labVariantRef, type ThesisTrial } from '@market-reps/arena-contract';
import { parseDirectionalPackets } from './directional-run.ts';
import { startDirectionalShadow, type DirectionalShadowLock } from './directional-shadow.ts';

export async function loadExecutionExperiment(folder: string, reference: string) {
  const [lockRaw, input, savedReceipt, savedIntents] = await Promise.all(
    ['directional-lock.json', 'events.ndjson', 'receipt.json', 'order-intents.ndjson'].map(name => readFile(join(folder, name), 'utf8')));
  const lock: DirectionalShadowLock = JSON.parse(lockRaw);
  const source: ThesisTrial = JSON.parse(lock.sourceJson);
  const strategy = source.variants.find(row => labVariantRef(row.draft) === reference);
  if (!strategy?.ruleFingerprint || !source.execution?.marketRules) throw new Error('Choose a frozen strategy with captured market rules.');
  const replay = startDirectionalShadow(lock);
  const packets = parseDirectionalPackets(input);
  for (const packet of packets) replay.ingest(packet);
  const tapeHash = sha256(input);
  const files = replay.finish(tapeHash);
  assert.equal(files['receipt.json'], savedReceipt, 'Replay disagrees with the archived receipt.');
  assert.equal(files['order-intents.ndjson'], savedIntents, 'Replay disagrees with the locked order intents.');
  const intents = savedIntents.trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as DirectionalIntent & { reference: string });
  const entry = intents.find(intent => intent.reference === reference && intent.leg === 'entry' && intent.terms);
  if (!entry?.terms) throw new Error('This locked strategy has no priced entry in the selected tape.');
  const throughAt = packets.at(-1)!.receivedAt;
  const rules = source.execution.marketRules;
  const parent: PaperParent = { market: source.execution.market!, signalHash: strategy.ruleFingerprint, tapeHash,
    start: entry.decisionAt, deadline: entry.decisionAt + 30_000, latencyMs: entry.arrivalAt - entry.decisionAt,
    side: 'buy', quantityLots: entry.terms.requestedBaseLots, capQuoteLots: entry.terms.limitPriceQuoteLotsPerUnit,
    slices: 1, bookMaxAgeMs: source.execution.bookMaxAgeMs, baseLotsDecimals: rules.baseLotsDecimals,
    tickSize: rules.tickSize, takerFee: rules.takerFee };
  const frames: ExecutionFrame[] = [];
  for (const {event,receivedAt} of packets) {
    if (receivedAt > parent.deadline) break;
    if (event.kind === 'book' || event.kind === 'book-gap') {
      if (receivedAt <= parent.start) frames.length = 0;
      frames.push({ at: receivedAt, book: event.kind === 'book' ? event.book : null });
    }
  }
  const original = files['account-events.ndjson'].trim().split('\n').map(line => JSON.parse(line))
    .find(row => row.reference === reference && row.orderId === entry.orderId && row.leg === 'entry');
  if (!original) throw new Error('The archived immediate order has no account evidence.');
  return { parent, frames, throughAt, strategy: strategy.name, rule: describeLabRule(strategy.draft), capBps: source.execution.capBps, original };
}

export function comparePaperSchedules(experiment: Awaited<ReturnType<typeof loadExecutionExperiment>>, path: string, count: number, maxSteps = Infinity) {
  const { parent, frames, throughAt, original } = experiment;
  function run(slices: number, budget: number) {
    const runner = openPaperTwap(path, { ...parent, slices }, frames, throughAt);
    try {
      for (let i = 0; i < budget; i++) if (!runner.next()) break;
      return runner.report();
    } finally { runner.close(); }
  }
  const immediate = run(1, 1);
  const row = immediate.ledger[0];
  assert.deepEqual([row.filledLots, row.turnoverAtoms, row.feeAtoms], [original.filledBaseLots, original.quoteLots, original.feeQuoteLots],
    'The immediate control must reproduce the archived fill and fees.');
  const twap = run(count, maxSteps);
  return { strategy: experiment.strategy, rule: experiment.rule, capBps: experiment.capBps, immediate, twap,
    commitment: sha256(document([immediate.ledgerHash, twap.ledgerHash])) };
}
