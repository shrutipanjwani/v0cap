import type { PaperRunLedger, PrivateRounds, SignalTrace } from '@market-reps/arena-contract';
import { labVariantRef, marketBase } from '@market-reps/arena-contract';
import { ndjson, sha256 } from '@market-reps/execution';
import { matchesPaperRun } from './paper-run-ledger.ts';
import { runFundedReplay } from './funded-replay.ts';
import { loadStrategyLab } from './strategy-evaluation.ts';

export async function tracePaperDecision(folder: string, round: NonNullable<PrivateRounds['round']>, ledger: PaperRunLedger,
  reference: string, windowStartAt: number): Promise<SignalTrace> {
  const variant = round.variants.find(item => labVariantRef(item.draft) === reference);
  const expected = ledger.variants.find(row => row.reference === reference);
  if (!matchesPaperRun(round, ledger) || !variant?.ruleFingerprint || !expected ||
      !round.report.windows.some(window => window.startAt === windowStartAt)) throw new Error('Unknown locked decision.');
  const source = await loadStrategyLab(folder, round.execution, round.execution.marketRules, round.report.market, round.report.entryCutoffAt, true);
  if (source.tapeId !== ledger.tapeId) throw new Error('The tape differs from the frozen ledger.');
  const trace = source.traceWindow(variant.draft, windowStartAt);
  const samples = new Map(trace.frames.filter(frame => frame.sampledAt !== null).map(frame => [frame.sampledAt, frame]));
  const scheduledExits: SignalTrace['scheduledExits'] = [];
  const market = source.continuous(round.variants.map(item => item.draft), reference, true);
  const replay = runFundedReplay(market, round.execution, { from: ledger.captureStartedAt, through: ledger.accountedThrough, events: [] }, true, (at, result) => {
    if (at < windowStartAt || at >= windowStartAt + market.windowMs) return;
    if (result.kind === 'intent' && result.intent.leg === 'exit') {
      const { orderId, decisionAt, arrivalAt } = result.intent;
      scheduledExits.push({ orderId, decisionAt, arrivalAt });
      return;
    }
    if (result.kind !== 'intent' && result.kind !== 'skip') return;
    const frame = samples.get(at);
    if (!frame || !frame.passed) throw new Error('The order transition has no matching signal sample.');
    frame.action = result.kind === 'skip' ? result.reason : 'Submit paper entry';
    if (result.kind === 'intent') frame.intent = result.intent;
  });
  if (expected.decisionLedgerSha256 !== sha256(ndjson(replay.decisions)) || expected.fillLedgerSha256 !== sha256(ndjson(replay.fills))) {
    throw new Error('Replay differs from the saved decision or fill ledger.');
  }
  return { protocol: 'phoenix-decision-trace-v1', market: round.report.market, tapeId: ledger.tapeId, commitment: round.commitment,
    baseSymbol: marketBase(round.report.market), baseLotsPerUnit: ledger.baseLotsPerSol, quoteLotsPerUsd: ledger.quoteLotsPerUsd,
    ledgerId: ledger.evidenceId, ruleFingerprint: variant.ruleFingerprint, reference, ...trace, scheduledExits };
}
