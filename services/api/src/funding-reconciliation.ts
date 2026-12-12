import { join } from 'node:path';
import type { FundedRound, PaperRunLedger, ThesisTrial } from '@market-reps/arena-contract';
import type { FastifyBaseLogger } from 'fastify';
import { isVerifiedPrivateRound } from './capital-readiness.ts';
import { FundingHistoryPending } from './funded-round.ts';
import { rebuildPaperRun, reconcilePaperRunLedger } from './paper-run-ledger.ts';
import type { openTheses } from './thesis-store.ts';

const pollIntervalMs = 30_000;
const retryDelayMs = 5 * 60_000;
type Job = { thesisId: string; round: ThesisTrial; nextAttemptAt: number };

export function openFundingReconciliation(directory: string, store: ReturnType<typeof openTheses>, log: FastifyBaseLogger) {
  const pending = new Map<string, Job>();
  const inFlight = new Map<string, Promise<FundedRound>>();
  const building = new Map<string, Promise<PaperRunLedger>>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let sweep: Promise<void> | undefined;
  let stopped = false;

  function queue(thesisId: string, round: ThesisTrial) {
    const key = thesisId + ':' + round.id;
    if (!pending.has(key) && isVerifiedPrivateRound(round)) {
      pending.set(key, { thesisId, round, nextAttemptAt: Date.now() });
    }
  }

  async function prepare(thesisId: string, round: ThesisTrial) {
    const saved = store.paperRun(thesisId, round);
    if (saved) return saved;
    const key = thesisId + ':' + round.id;
    const current = building.get(key);
    if (current) return current;
    const run = rebuildPaperRun(join(directory, 'tapes', round.id), round).then(ledger => {
      store.savePaperRun(thesisId, round, ledger);
      return ledger;
    }).finally(() => building.delete(key));
    building.set(key, run);
    return run;
  }

  async function reconcile(thesisId: string, round: ThesisTrial): Promise<FundedRound> {
    const key = thesisId + ':' + round.id;
    const existing = store.runFunding(thesisId, round);
    if (existing) return existing;
    const current = inFlight.get(key);
    if (current) return current;

    const run = prepare(thesisId, round).then(async ledger => {
      const result = await reconcilePaperRunLedger(round, ledger, store.legacyFunding(thesisId, round)?.fundingRaw);
      const latest = store.get(thesisId);
      if (!latest) throw new Error('The thesis no longer exists.');
      const saved = store.runFunding(thesisId, round, ledger);
      if (saved) return saved;
      if (store.saveRunFunding(thesisId, round, ledger, result)) {
        store.change(thesisId, () => 'Phoenix funding reconciled against the saved paper run ledger.');
      }
      return result.evidence;
    }).finally(() => inFlight.delete(key));
    inFlight.set(key, run);
    return run;
  }

  async function runDue() {
    for (const [key, job] of pending) {
      if (stopped) return;
      if (job.nextAttemptAt > Date.now()) continue;
      try {
        await reconcile(job.thesisId, job.round);
        pending.delete(key);
      } catch (error) {
        job.nextAttemptAt = error instanceof FundingHistoryPending ? error.retryAt : Date.now() + retryDelayMs;
        if (!(error instanceof FundingHistoryPending)) {
          log.warn({ err: error, roundId: job.round.id, retryAt: job.nextAttemptAt }, 'Automatic Phoenix funding reconciliation will retry');
        }
      }
    }
  }

  function poll() {
    if (!stopped && !sweep) sweep = runDue().finally(() => { sweep = undefined; });
  }

  function start() {
    for (const thesisId of store.ids()) {
      try {
        const record = store.get(thesisId);
        if (!record) continue;
        for (const round of store.completedTrials(record.thesis)) {
          if (!store.runFunding(thesisId, round)) queue(thesisId, round);
        }
      } catch (error) {
        log.warn({ err: error, thesisId }, 'Could not restore completed paper rounds for funding reconciliation');
      }
    }
    poll();
    timer = setInterval(poll, pollIntervalMs);
    timer.unref();
  }

  async function close() {
    stopped = true;
    clearInterval(timer);
    await sweep;
  }

  return { start, close, queue, prepare, reconcile };
}
