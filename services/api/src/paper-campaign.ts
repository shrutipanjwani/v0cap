import { createHash, randomUUID } from 'node:crypto';
import type { FundedRound, PaperCampaign, PaperCampaignLock, PaperCampaignReview, PaperRunLedger, ThesisTrial } from '@market-reps/arena-contract';
import type { FastifyBaseLogger } from 'fastify';
import type { openTheses } from './thesis-store.ts';

const hourMs = 3_600_000;

function campaignCommitment(lock: Omit<PaperCampaignLock, 'commitment'>) {
  return createHash('sha256').update(JSON.stringify({ protocol: 'v0cap-paper-campaign-v1', lock })).digest('hex');
}

export function lockPaperCampaign(input: Omit<PaperCampaignLock, 'id' | 'lockedAt' | 'expiresAt' | 'commitment'>): PaperCampaign {
  const lockedAt = Date.now();
  const expiresAt = lockedAt + ((input.roundLimit - 1) * input.intervalHours + 1) * hourMs;
  const lock = { ...input, id: randomUUID(), lockedAt, expiresAt };
  return { lock: { ...lock, commitment: campaignCommitment(lock) }, runs: [], status: 'active' };
}

export function nextCampaignRunAt(campaign: PaperCampaign) {
  if (campaign.status !== 'active' || campaign.runs.length >= campaign.lock.roundLimit) return;
  const last = campaign.runs.at(-1);
  const at = last ? last.startedAt + campaign.lock.intervalHours * hourMs : campaign.lock.lockedAt;
  return at < campaign.lock.expiresAt ? at : undefined;
}

export function finishCampaignRun(campaign: PaperCampaign | undefined, trial: ThesisTrial) {
  const run = campaign?.runs.at(-1);
  if (!campaign || !run || run.id !== trial.id || trial.status === 'recording') return;
  run.status = trial.status;
  if (trial.error) run.error = trial.error;
  if (campaign.status === 'active' && campaign.runs.length === campaign.lock.roundLimit) campaign.status = 'complete';
}

export function reviewPaperCampaign(campaign: PaperCampaign, trials: ThesisTrial[], fundingFor: (trial: ThesisTrial) => FundedRound | undefined,
  paperFor: (trial: ThesisTrial) => PaperRunLedger | undefined): PaperCampaignReview {
  return { id: campaign.lock.id, nextRunAt: nextCampaignRunAt(campaign), rounds: campaign.runs.flatMap(run => {
    const trial = trials.find(item => item.id === run.id);
    if (!trial?.report) return [];
    const funding = fundingFor(trial);
    const ledger = funding ?? paperFor(trial);
    if (!ledger) return [];
    const variants = campaign.lock.variants.map(variant => {
      const row = ledger.variants.find(item => item.ruleFingerprint === variant.ruleFingerprint);
      const ruleSkipWindows = row?.windows.filter(window => window.ruleSkips > 0).length ?? 0;
      return { ruleSkipWindows,
        filled: row ? Number(row.filledEntryBaseLots) / Number(ledger.baseLotsPerSol) : 0,
        requested: row ? Number(row.requestedEntryBaseLots) / Number(ledger.baseLotsPerSol) : 0,
        realizedAfterFundingUsd: funding && row && Number(row.filledEntryBaseLots) > 0
          ? Number(row.realizedNetQuoteLots) / Number(funding.quoteLotsPerUsd) : null };
    });
    return [{ id: run.id, funded: !!funding, variants }];
  }) };
}

type StoredThesis = NonNullable<ReturnType<ReturnType<typeof openTheses>['get']>>;

export function schedulePaperCampaigns(store: ReturnType<typeof openTheses>, log: FastifyBaseLogger,
  recover: (record: StoredThesis) => void, launch: (record: StoredThesis, lock: PaperCampaignLock) => boolean) {
  const active = new Set<string>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;

  function tick() {
    if (stopped) return;
    for (const id of active) {
      try {
        const record = store.get(id);
        const campaign = record?.thesis.campaign;
        if (!record || campaign?.status !== 'active') {
          active.delete(id);
          continue;
        }
        const { commitment, ...lock } = campaign.lock;
        if (campaignCommitment(lock) !== commitment) {
          campaign.status = 'stopped';
          store.update(record, 'Paper campaign stopped because its lock could not be verified.');
          active.delete(id);
          continue;
        }
        recover(record);
        if (record.thesis.trial?.status === 'recording' || record.thesis.campaign?.status !== 'active') continue;
        const now = Date.now();
        const nextAt = nextCampaignRunAt(campaign);
        if (nextAt === undefined || now >= lock.expiresAt) {
          campaign.status = 'expired';
          store.update(record, 'Paper campaign reached its scheduling deadline.');
          active.delete(id);
        } else if (now >= nextAt && launch(record, campaign.lock)) return;
      } catch (error) {
        log.warn({ err: error, thesisId: id }, 'Could not advance paper campaign');
      }
    }
  }

  return {
    start() {
      for (const id of store.ids()) {
        try {
          if (store.get(id)?.thesis.campaign?.status === 'active') active.add(id);
        } catch (error) {
          log.warn({ err: error, thesisId: id }, 'Could not restore paper campaign');
        }
      }
      tick();
      timer = setInterval(tick, 5_000);
      timer.unref();
    },
    track(id: string) { active.add(id); },
    close() { stopped = true; clearInterval(timer); },
  };
}
