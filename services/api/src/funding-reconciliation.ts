import { join } from 'node:path';
import type { FundedRound, ThesisTrial } from '@market-reps/arena-contract';
import type { FastifyBaseLogger } from 'fastify';
import { isVerifiedPrivateRound } from './capital-readiness.ts';
import { FundingHistoryPending, phoenixFundingReadyAt, reconcileFundedRound } from './funded-round.ts';
import type { openTheses } from './thesis-store.ts';

const pollIntervalMs = 30_000;
const retryDelayMs = 5 * 60_000;
type Job = { thesisId: string; round: ThesisTrial; nextAttemptAt: number };

export function openFundingReconciliation(directory: string, store: ReturnType<typeof openTheses>, log: FastifyBaseLogger) {
  const pending = new Map<string, Job>();
  const inFlight = new Map<string, Promise<FundedRound>>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let sweep: Promise<void> | undefined;
  let stopped = false;

  function queue(thesisId: string, round: ThesisTrial) {
    const key = thesisId + ':' + round.id;
    if (!pending.has(key) && isVerifiedPrivateRound(round)) {
      pending.set(key, { thesisId, round, nextAttemptAt: phoenixFundingReadyAt(round.report.startedAt) });
    }
  }

  async function reconcile(thesisId: string, round: ThesisTrial): Promise<FundedRound> {
    const key = thesisId + ':' + round.id;
    const existing = store.fundedRound(thesisId, round);
    if (existing) return existing;
    const current = inFlight.get(key);
    if (current) return current;

    const run = reconcileFundedRound(join(directory, 'tapes', round.id), round).then(result => {
      const latest = store.get(thesisId);
      if (!latest) throw new Error('The thesis no longer exists.');
      const saved = store.fundedRound(thesisId, round);
      if (saved) return saved;
      if (store.saveFundedRound(thesisId, round, result)) {
        store.update(latest, 'Phoenix funding reconciled against every variant in the locked round.');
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
          if (!store.fundedRound(thesisId, round)) queue(thesisId, round);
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

  return { start, close, queue, reconcile };
}
