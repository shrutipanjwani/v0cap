import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { ForwardTrialSummary, PerpForwardSummary } from '@market-reps/arena-contract';
import { evaluatePerpCohort } from './perp-cohort.ts';
import { evaluateForward, evaluatePerpForward, evaluateStrategy, parsePerpStrategySpec, parseStrategySpec } from './strategy-evaluation.ts';

try {
  const { positionals: [folder, config, extra], values } = parseArgs({ allowPositionals: true, options: {
    summary: { type: 'boolean' }, forward: { type: 'boolean' }, perp: { type: 'boolean' }, cohort: { type: 'boolean' },
  } });
  if (!folder || extra !== undefined || (values.perp && values.forward) || (values.cohort && !values.perp)) {
    throw new Error('Usage: npm run replay:strategy -- <recording-folder> [strategy.json] [--perp [--cohort] | --forward] [--summary]');
  }
  const root = process.env.INIT_CWD || process.cwd();
  const source = config ? resolve(root, config) : new URL(values.perp ? '../perp-strategy-example.json' : '../strategy-example.json', import.meta.url);
  const rules = JSON.parse(await readFile(source, 'utf8'));
  const recording = resolve(root, folder);
  let output: unknown;
  if (values.perp) {
    const report = await evaluatePerpForward(recording, parsePerpStrategySpec(rules));
    const cohort = values.cohort ? await evaluatePerpCohort(recording, report) : undefined;
    if (values.summary) {
      const { protocol, market, evidenceSha256, lockedBeforeCapture, startedAt, windowMs, phoenix, qualification, comparison, context, flow, trials } = report;
      output = { protocol, market, evidenceSha256, lockedBeforeCapture, startedAt, windowMs, phoenix, qualification, comparison, context, flow,
        trials: trials.map(({ runs, ...window }) => ({ ...window, runs: runs.map(({ variant, result, netPnlUsd, reason }) => ({ variant, result, netPnlUsd, reason })) })),
        ...(cohort && { cohort: { protocol: cohort.protocol, cohortCommitment: cohort.cohortCommitment, comparableTrials: cohort.comparableTrials,
          triggeredTrials: cohort.triggeredTrials, standings: cohort.standings, qualification: cohort.qualification } }),
      } satisfies PerpForwardSummary;
    } else output = cohort ? { ...report, cohort } : report;
  } else if (values.forward) {
    const report = await evaluateForward(recording, parseStrategySpec(rules));
    const { protocol, market, evidenceSha256, lockedBeforeCapture, startedAt, windowMs, phoenix, spot, qualification, comparison, trials } = report;
    output = values.summary ? {
      protocol, market, evidenceSha256, lockedBeforeCapture, startedAt, windowMs, phoenix, spot, qualification, comparison,
      trials: trials.map(({ startAt, endAt, outcome, opportunity, runs }) => ({
        startAt, endAt, outcome, spotStatuses: opportunity?.spot.map(row => row.status) ?? [],
        runs: runs.map(({ variant, result, netPnlUsd, reason }) => ({ variant, result, netPnlUsd, reason })),
      })),
    } satisfies ForwardTrialSummary : report;
  } else {
    const report = await evaluateStrategy(recording, parseStrategySpec(rules));
    output = values.summary ? {
      protocol: report.protocol, market: report.market, evidenceSha256: report.evidenceSha256, qualification: report.qualification,
      runs: report.runs.map(({ result, netPnlUsd }, index) => ({ version: index + 1, result, netPnlUsd })),
    } : report;
  }
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Strategy replay failed.');
  process.exitCode = 1;
}
