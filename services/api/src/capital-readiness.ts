import { createHash } from 'node:crypto';
import { labRulePayload, remainingLabExposure } from '@market-reps/arena-contract';
import type { CapitalReadiness, DevnetSettlementReceipt, LabReport, ReadinessCheck, Thesis, ThesisTrial } from '@market-reps/arena-contract';

const policy = 'forward-capital-v1';
const hours = 3_600_000;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function ruleHash(rule: ThesisTrial['variants'][number]) {
  return digest(labRulePayload(rule.draft));
}

function cohortKey(trial: ThesisTrial | undefined) {
  if (!trial?.execution || trial.execution.bookMaxAgeMs !== 1_000) return;
  if (trial.variants.some(rule => rule.ruleFingerprint !== ruleHash(rule) ||
    rule.rulePayload !== undefined && rule.rulePayload !== JSON.stringify(labRulePayload(rule.draft)))) return;
  if (trial.commitment !== digest({ protocol: 'v0cap-forward-v2', execution: trial.execution,
    variants: trial.variants, id: trial.id, lockedAt: trial.lockedAt, endsAt: trial.endsAt })) return;
  return digest({ execution: trial.execution, rules: trial.variants.map(ruleHash).sort(), simulator: 'strategy-lab-replay-v1' });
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
      report.bookMaxAgeMs !== 1_000 || report.protocol !== 'strategy-lab-replay-v1' || report.market !== 'SOL-PERP' ||
      !report.windows.length || seen.has(report.tapeId) || trial.lockedAt < previousEnd ||
      report.comparableWindows !== report.windows.filter(window => window.comparable).length ||
      report.series.length !== trial.variants.length || trial.variants.some(rule =>
        !report.series.some(series => series.draft.kind === rule.draft.kind && series.draft.threshold === rule.draft.threshold))) continue;
    if (report.windows.some(window => window.startAt < report.startedAt || window.startAt + report.windowMs > trial.endsAt + 1_000 ||
      window.decisions.length !== trial.variants.length ||
      trial.variants.some(rule => window.decisions.filter(row => row.kind === rule.draft.kind).length !== 1) ||
      window.decisions.some(row => [row.entry, row.exit].some(fill => fill && (fill.bookAgeMs < 0 || fill.bookAgeMs > report.bookMaxAgeMs))))) continue;
    seen.add(report.tapeId);
    previousEnd = trial.endsAt;
    results.push({ trial, report });
  }
  return results;
}

export function evaluateCapitalReadiness(thesis: Thesis, completed: ThesisTrial[], devnetSettlement?: DevnetSettlementReceipt): CapitalReadiness {
  const reference = thesis.trial;
  const sessions = matchingEvidence(reference, completed);
  const windows = sessions.flatMap(session => session.report.windows);
  const comparable = windows.filter(window => window.comparable).length;
  const span = sessions.length < 2 ? 0 : (sessions[sessions.length - 1].trial.lockedAt - sessions[0].trial.lockedAt) / hours;
  const notionalUsd = reference?.execution?.notionalUsd ?? thesis.notionalUsd;
  const sharedChecks = [
    check('sessions', 'Distinct forward sessions', sessions.length, 3, 'count'),
    check('session-span', 'Time between first and latest session', span, 24, 'hours'),
    check('paired-windows', 'Comparable forward windows', comparable, 30, 'count'),
    check('shared-coverage', 'Windows with shared market observations', windows.length
      ? windows.filter(window => window.observations > 0).length / windows.length : null, 0.9, 'fraction'),
  ];
  const variants: CapitalReadiness['variants'] = (reference?.variants ?? []).map(rule => {
    const kind = rule.draft.kind;
    let closed = 0;
    let pricedSignals = 0;
    let requested = 0;
    let filled = 0;
    let residualWindows = 0;
    let net = 0;
    let peak = 0;
    let maxDrawdown = 0;
    let positiveSessions = 0;
    for (const { report } of sessions) {
      let sessionNet = 0;
      for (const window of report.windows) {
        const decision = window.decisions.find(row => row.kind === kind);
        if (!decision) continue;
        if (decision.result !== 'flat' && (window.observations > 0 || decision.entry)) pricedSignals++;
        if (decision.entry) {
          requested += decision.entry.requestedSol;
          filled += decision.entry.filledSol;
        }
        if (remainingLabExposure(decision) > 0) residualWindows++;
        if (window.comparable && decision.result === 'closed' && decision.netPnlUsd !== null) {
          closed++;
          net += decision.netPnlUsd;
          sessionNet += decision.netPnlUsd;
          peak = Math.max(peak, net);
          maxDrawdown = Math.max(maxDrawdown, peak - net);
        }
      }
      if (sessionNet > 0) positiveSessions++;
    }
    const pricedEntries = windows.filter(window => window.decisions.some(row => row.kind === kind && row.entry !== null)).length;
    const checks = [
      ...sharedChecks,
      check('closed-trades', 'Closed positions in comparable windows', closed, 10, 'count'),
      check('entry-coverage', 'Entry signals priced on fresh books', pricedSignals ? pricedEntries / pricedSignals : null, 0.9, 'fraction'),
      check('entry-fill', 'Requested entry size filled', requested > 0 ? filled / requested : null, 0.95, 'fraction'),
      check('exit-exposure', 'Windows with exposure past the scheduled exit', filled > 0 ? residualWindows : null, 0, 'count', 'at-most'),
      check('realized-net', 'Realized P&L after modeled taker fees', closed ? net : null, 0, 'usd', 'above'),
      check('profitable-sessions', 'Forward sessions with positive realized P&L', positiveSessions, 2, 'count'),
      check('drawdown', 'Realized drawdown across comparable windows', closed ? maxDrawdown : null, notionalUsd * 0.01, 'usd', 'at-most'),
    ];
    return { name: rule.name, kind, ruleFingerprint: ruleHash(rule), checks,
      status: checks.every(row => row.passed) ? 'paper-qualified' : 'building-evidence' };
  });
  return {
    policy, evidenceId: digest({ policy, cohort: cohortKey(reference), sessions: sessions.map(({ trial, report }) => [trial.commitment, report.tapeId]) }),
    trialId: reference?.id ?? null, notionalUsd, completedSessions: sessions.length, windows: windows.length, comparableWindows: comparable,
    sessions: sessions.map(({ trial, report }) => ({ lockedAt: trial.lockedAt, commitment: trial.commitment, tapeId: report.tapeId,
      comparableWindows: report.comparableWindows, windows: report.windows.length })),
    variants, devnetSettlement, fundingBlockers: ['Phoenix funding and live position risk controls need verification.',
      ...(devnetSettlement ? [] : ['Wallet-authorized devnet deposit and withdrawal need reconciliation.']),
      'Privacy Ring capital release and Phoenix collateral handoff need verification.'],
  };
}
