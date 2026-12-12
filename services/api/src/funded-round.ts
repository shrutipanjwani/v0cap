import { createHash } from 'node:crypto';
import { QUOTE_LOTS_PER_USD } from '@ellipsis-labs/rise';
import { labVariantRef, marketBase } from '@market-reps/arena-contract';
import type { FundedRound, FundedRoundVariant, ThesisTrial } from '@market-reps/arena-contract';
import { isVerifiedPrivateRound } from './capital-readiness.ts';
import { runFundedReplay } from './funded-replay.ts';
import { fetchPhoenixFunding, parsePhoenixFunding } from './phoenix-funding-tape.ts';
import { ndjson } from './replay-artifact.ts';
import { loadStrategyLab } from './strategy-evaluation.ts';

const hour = 3_600_000;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const hashRows = (rows: unknown[]) => digest(ndjson(rows));

export function phoenixFundingReadyAt(tapeThrough: number) {
  return (Math.floor(tapeThrough / hour) + 2) * hour;
}

export class FundingHistoryPending extends Error {
  readonly retryAt: number;

  constructor(retryAt: number) {
    super('Phoenix funding history has not reached the publication required for this round.');
    this.retryAt = retryAt;
  }
}

export function matchesFundedRound(trial: ThesisTrial, evidence: FundedRound) {
  const { evidenceId, ...content } = evidence;
  return evidence.protocol === 'v0cap-funded-round-v1' && evidence.trialCommitment === trial.commitment &&
    evidence.tapeId === trial.report?.tapeId && (evidence.market ?? 'SOL-PERP') === trial.report?.market && trial.variants.length === evidence.variants.length &&
    trial.variants.every((rule, index) => evidence.variants[index].reference === labVariantRef(rule.draft) &&
      evidence.variants[index].ruleFingerprint === rule.ruleFingerprint) &&
    evidenceId === digest(JSON.stringify(content));
}

type RawFunding = string | ((from: number, through: number, symbol: string) => Promise<string>);

export async function reconcileFundedRound(folder: string, trial: ThesisTrial, source: RawFunding = fetchPhoenixFunding) {
  if (!isVerifiedPrivateRound(trial)) throw new Error('A verified completed forward round is required.');
  const symbol = marketBase(trial.execution.market);
  const market = await loadStrategyLab(folder, trial.execution, trial.execution.marketRules, trial.execution.market, trial.report.entryCutoffAt);
  const { rules } = market;
  const drafts = trial.variants.map(rule => rule.draft);
  const replay = market.evaluate(drafts, trial.commitment, trial.lockedAt);
  if (market.captureStartedAt < trial.lockedAt || JSON.stringify(replay) !== JSON.stringify(trial.report)) {
    throw new Error('The recorded tape does not reproduce the archived forward round.');
  }
  const bookTapeThrough = market.features().to;
  const readyAt = phoenixFundingReadyAt(bookTapeThrough);
  const nextSettlementHour = readyAt - hour;
  const through = nextSettlementHour + 60_000;
  if (typeof source === 'function' && Date.now() < readyAt) {
    throw new FundingHistoryPending(readyAt);
  }
  const fundingRaw = typeof source === 'string' ? source : await source(market.captureStartedAt, through, symbol);
  const history = parsePhoenixFunding(fundingRaw, rules.baseLotsDecimals, symbol);
  if (history.from > market.captureStartedAt || history.through !== through ||
      !history.events.some(event => event.at >= nextSettlementHour && event.at <= through)) {
    throw new Error('Funding evidence must cover the locked tape through the first settlement hour after it ends.');
  }
  const variants: FundedRoundVariant[] = trial.variants.map(rule => {
    const reference = labVariantRef(rule.draft);
    const { summary, accounting, decisions, fills, funding } = runFundedReplay(market.continuous(drafts, reference), trial.execution, history);
    return { reference, ruleFingerprint: rule.ruleFingerprint!, decisionLedgerSha256: hashRows(decisions),
      fillLedgerSha256: hashRows(fills), fundingLedgerSha256: hashRows(funding), ...summary,
      endingPositionBaseLots: accounting.endingPositionBaseLots, realizedNetQuoteLots: accounting.realizedAfterFeesAndFundingQuoteLots,
      tradingFeesQuoteLots: accounting.tradingFeesQuoteLots, fundingPaidQuoteLots: accounting.fundingPaidQuoteLots,
      fundingReceivedQuoteLots: accounting.fundingReceivedQuoteLots };
  });
  const content = { protocol: 'v0cap-funded-round-v1' as const, ...(replay.market !== 'SOL-PERP' && { market: replay.market }), trialCommitment: trial.commitment,
    tapeId: replay.tapeId, fundingSourceSha256: digest(fundingRaw), bookTapeThrough,
    accountedThrough: history.through, quoteLotsPerUsd: String(QUOTE_LOTS_PER_USD),
    baseLotsPerSol: String(10n ** BigInt(rules.baseLotsDecimals)), variants };
  const evidence: FundedRound = { ...content, evidenceId: digest(JSON.stringify(content)) };
  return { evidence, fundingRaw };
}
