import { createHash } from 'node:crypto';
import { QUOTE_LOTS_PER_USD } from '@ellipsis-labs/rise';
import { arenaMarkets, labRulePayload, labVariantRef, marketBase } from '@market-reps/arena-contract';
import type { ArenaMarket, CapitalReadiness, DevnetSettlementReceipt, FundedRound, LabReport, PrivateRounds, ReadinessCheck, Thesis, ThesisTrial } from '@market-reps/arena-contract';
import { forwardRoundCommitment } from './forward-protocol.ts';

const policy = 'forward-capital-v3';
const hours = 3_600_000;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function ruleHash(rule: ThesisTrial['variants'][number], market: ArenaMarket = 'SOL-PERP') {
  return digest(labRulePayload(rule.draft, market));
}

function cohortKey(trial: ThesisTrial | undefined) {
  if (!trial?.execution || trial.execution.bookMaxAgeMs !== 1_000) return;
  const market = trial.execution.market ?? 'SOL-PERP';
  if (!arenaMarkets.includes(market) || (trial.execution.market !== undefined &&
      trial.execution.marketRules?.symbol !== marketBase(market))) return;
  const hashes = trial.variants.map(rule => ruleHash(rule, market));
  if (new Set(trial.variants.map(rule => labVariantRef(rule.draft))).size !== hashes.length || new Set(hashes).size !== hashes.length) return;
  if (trial.variants.some(rule => rule.ruleFingerprint !== ruleHash(rule, market) ||
    rule.rulePayload !== undefined && rule.rulePayload !== JSON.stringify(labRulePayload(rule.draft, market)))) return;
  if (trial.commitment !== forwardRoundCommitment(trial)) return;
  return digest({ execution: trial.execution, rules: hashes.sort(), simulator: 'strategy-lab-replay-v1' });
}

export function hasVerifiedForwardLock(trial: ThesisTrial | undefined) {
  return cohortKey(trial) !== undefined;
}

function check(id: string, label: string, observed: number | null, target: number, unit: ReadinessCheck['unit'],
  requirement: ReadinessCheck['requirement'] = 'at-least'): ReadinessCheck {
  const passed = observed !== null && (requirement === 'at-least' ? observed >= target : requirement === 'at-most' ? observed <= target : observed > target);
  return { id, label, observed, target, unit, requirement, passed };
}

function matchingEvidence(reference: ThesisTrial | undefined, completed: ThesisTrial[]) {
  const cohort = cohortKey(reference);
  const seen = new Set<string>();
  const results: { report: LabReport; trial: ThesisTrial }[] = [];
  if (!cohort) return results;
  let previousEnd = 0;
  for (const trial of [...completed].sort((left, right) => left.lockedAt - right.lockedAt)) {
    const report = trial.report;
    if (!report || trial.status !== 'complete' || cohortKey(trial) !== cohort || report.commitment !== trial.commitment ||
      report.lockedAt !== trial.lockedAt || report.startedAt < trial.lockedAt || report.startedAt > trial.endsAt ||
      report.bookMaxAgeMs !== 1_000 || !['strategy-lab-replay-v1', 'strategy-lab-replay-v2'].includes(report.protocol) || report.market !== (trial.execution?.market ?? 'SOL-PERP') ||
      report.entryCutoffAt !== (trial.exitCoverage ? trial.endsAt : undefined) ||
      !report.windows.length || seen.has(report.tapeId) || trial.lockedAt < previousEnd ||
      report.comparableWindows !== report.windows.filter(window => window.comparable).length ||
      report.series.length !== trial.variants.length || trial.variants.some(rule =>
        !report.series.some(series => labVariantRef(series.draft) === labVariantRef(rule.draft) &&
          digest(labRulePayload(series.draft, report.market)) === rule.ruleFingerprint))) continue;
    if (report.windows.some(window => window.startAt < report.startedAt || window.startAt + report.windowMs > trial.endsAt + 1_000 ||
      window.decisions.length !== trial.variants.length ||
      trial.variants.some(rule => window.decisions.filter(row => labVariantRef(row) === labVariantRef(rule.draft) && row.kind === rule.draft.kind).length !== 1) ||
      window.decisions.some(row => [row.entry, row.exit].some(fill => fill && (fill.bookAgeMs < 0 || fill.bookAgeMs > report.bookMaxAgeMs))))) continue;
    seen.add(report.tapeId);
    previousEnd = trial.endsAt;
    results.push({ trial, report });
  }
  return results;
}

export function isVerifiedPrivateRound(trial: ThesisTrial): trial is NonNullable<PrivateRounds['round']> {
  return matchingEvidence(trial, [trial]).length === 1;
}

export function evaluateCapitalReadiness(thesis: Thesis, completed: ThesisTrial[], devnetSettlement?: DevnetSettlementReceipt,
  fundingFor: (trial: ThesisTrial) => FundedRound | undefined = () => undefined): CapitalReadiness {
  const market = thesis.market ?? 'SOL-PERP';
  const reference = (thesis.trial?.execution?.market ?? 'SOL-PERP') === market ? thesis.trial : undefined;
  const matching = matchingEvidence(reference, completed);
  const sessions = matching.flatMap(({ trial, report }) => {
    const funded = fundingFor(trial);
    if (funded?.protocol !== 'v0cap-funded-round-v2' || !funded.runLedgerId) return [];
    const entryThrough = Math.min(funded.bookTapeThrough, trial.exitCoverage ? trial.endsAt : Infinity);
    const windows = funded.variants[0].windows.filter(window => window.endAt <= entryThrough);
    const comparable = windows.filter((window, index) => {
      const rows = funded.variants.map(variant => variant.windows[index]);
      const orders = rows.flatMap(row => row.orders);
      return rows.every(row => row.coveredObservations > 0) && orders.every(order => order.requestedBaseLots !== null) &&
        orders.some(order => order.leg === 'entry' && BigInt(order.filledBaseLots) > 0n);
    }).length;
    return [{ trial, report, funded, windows: windows.length, comparable }];
  });
  const awaitingFunding = matching.length - sessions.length;
  const windows = sessions.reduce((total, session) => total + session.windows, 0);
  const comparable = sessions.reduce((total, session) => total + session.comparable, 0);
  const span = sessions.length < 2 ? 0 : (sessions[sessions.length - 1].trial.lockedAt - sessions[0].trial.lockedAt) / hours;
  const notionalUsd = reference?.execution?.notionalUsd ?? thesis.notionalUsd;
  const hasReferenceFunding = sessions.some(session => session.trial.id === reference?.id);
  const sharedChecks = [
    check('funding-verified', 'Funding reconciled for the active round', Number(hasReferenceFunding), 1, 'count'),
    check('sessions', 'Distinct funding-reconciled sessions', sessions.length, 3, 'count'),
    check('session-span', 'Time between first and latest session', span, 24, 'hours'),
  ];
  const usd = (lots: bigint) => Number(lots) / Number(QUOTE_LOTS_PER_USD);
  const variants: CapitalReadiness['variants'] = (reference?.variants ?? []).map(rule => {
    const kind = rule.draft.kind;
    const fingerprint = ruleHash(rule, market);
    let closed = 0;
    let pricedSignals = 0;
    let pricedEntries = 0;
    let requested = 0n;
    let filled = 0n;
    let failedExits = 0;
    let openSessions = 0;
    let net = 0n;
    let maxDrawdown = 0n;
    let positiveSessions = 0;
    let coveredWindows = 0;
    let executionWindows = 0;
    for (const { funded, windows: entryWindows } of sessions) {
      const row = funded.variants.find(variant => variant.ruleFingerprint === fingerprint);
      if (!row) continue;
      for (const window of row.windows.slice(0, entryWindows)) {
        if (window.coveredObservations > 0) coveredWindows++;
        if (window.orders.some(order => order.leg === 'entry' && BigInt(order.filledBaseLots) > 0n) &&
          window.orders.every(order => order.requestedBaseLots !== null)) executionWindows++;
      }
      const sessionNet = BigInt(row.realizedNetQuoteLots);
      const drawdown = BigInt(row.realizedDrawdownQuoteLots);
      closed += row.closedPositions;
      pricedSignals += row.entryAttempts;
      pricedEntries += row.pricedEntries;
      requested += BigInt(row.requestedEntryBaseLots);
      filled += BigInt(row.filledEntryBaseLots);
      failedExits += row.failedExits;
      if (BigInt(row.endingPositionBaseLots) > 0n) openSessions++;
      net += sessionNet;
      if (drawdown > maxDrawdown) maxDrawdown = drawdown;
      if (sessionNet > 0n && row.closedPositions > 0 && BigInt(row.endingPositionBaseLots) === 0n) positiveSessions++;
    }
    const checks = [
      ...sharedChecks,
      check('execution-windows', 'Windows with a modeled entry fill', executionWindows, 30, 'count'),
      check('signal-coverage', 'Windows with this rule’s required market observations', windows ? coveredWindows / windows : null, 0.9, 'fraction'),
      check('closed-trades', 'Positions fully closed', closed, 10, 'count'),
      check('entry-coverage', 'Entry signals priced on fresh books', pricedSignals ? pricedEntries / pricedSignals : null, 0.9, 'fraction'),
      check('entry-fill', 'Requested entry size filled', requested > 0n ? Number(filled) / Number(requested) : null, 0.95, 'fraction'),
      check('exit-exposure', 'Scheduled exits that left exposure', filled > 0n ? failedExits : null, 0, 'count', 'at-most'),
      check('ending-exposure', 'Sessions ending with open exposure', filled > 0n ? openSessions : null, 0, 'count', 'at-most'),
      check('realized-net', 'Realized P&L after modeled taker fees and Phoenix funding', filled > 0n ? usd(net) : null, 0, 'usd', 'above'),
      check('profitable-sessions', 'Forward sessions with positive realized P&L', positiveSessions, 2, 'count'),
      check('drawdown', 'Worst realized session drawdown', filled > 0n ? usd(maxDrawdown) : null, notionalUsd * 0.01, 'usd', 'at-most'),
    ];
    return { name: rule.name, kind, ruleFingerprint: fingerprint, checks,
      status: checks.every(row => row.passed) ? 'paper-qualified' : 'building-evidence' };
  });
  return {
    policy, evidenceId: digest({ policy, cohort: cohortKey(reference), activeRound: reference?.commitment,
      sessions: sessions.map(({ funded }) => funded.evidenceId) }),
    trialId: reference?.id ?? null, notionalUsd, completedSessions: sessions.length, windows, comparableWindows: comparable, awaitingFunding,
    sessions: sessions.map(({ trial, report, funded, comparable, windows }) => ({ lockedAt: trial.lockedAt, commitment: trial.commitment, tapeId: report.tapeId,
      comparableWindows: comparable, windows, fundedEvidenceId: funded.evidenceId, runLedgerId: funded.runLedgerId })),
    variants, devnetSettlement, fundingBlockers: [...(!hasReferenceFunding ? ['Reconcile Phoenix funding for the active locked round.'] : []),
      ...(market === 'BTC-PERP' ? ['BTC-PERP is available for paper trials. Live funding has not been enabled for this market.'] : []),
      'Live position limits and exit controls need verification.',
      ...(devnetSettlement ? [] : ['Wallet-authorized devnet deposit and withdrawal need reconciliation.']),
      'Verify that an owner-approved Privacy Rings release credits the exact Phoenix trader margin account.'],
  };
}
