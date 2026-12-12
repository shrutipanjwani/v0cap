import { labVariantRef } from '@market-reps/arena-contract';
import type { ExecutionStudy, ExecutionStudyResult, ThesisTrial } from '@market-reps/arena-contract';
import { quoteUsd } from '@market-reps/execution/phoenix';
import { isVerifiedPrivateRound } from './capital-readiness.ts';
import { loadStrategyLab } from './strategy-evaluation.ts';
import type { PaperSlice } from './strategy-evaluation.ts';

const policy = { slices: 4, intervalMs: 1_000 };

function result(target: bigint, orders: PaperSlice[], mark: bigint | undefined, scale: bigint): ExecutionStudyResult {
  let filled = 0n;
  let exited = 0n;
  let spent = 0n;
  let proceeds = 0n;
  let fees = 0n;
  let blockedOrders = 0;
  for (const order of orders) {
    if (order.leg === 'entry') {
      filled += order.filled;
      spent += order.turnover;
    } else {
      exited += order.filled;
      proceeds += order.turnover;
    }
    fees += order.fee;
    if (order.blocked) blockedOrders++;
  }
  if (filled > target || exited > filled) throw new Error('Paper fills exceeded the locked entry target or the filled position.');
  const leftover = filled - exited;
  const base = (lots: bigint) => Number(lots) / Number(scale);
  return { requestedBase: base(target), filledBase: base(filled), exitedBase: base(exited),
    peakLeftoverBase: base(leftover), windowsWithLeftover: Number(leftover > 0n), blockedOrders,
    feesUsd: quoteUsd(fees), realizedNetUsd: filled > 0n ? quoteUsd(proceeds - spent * exited / filled - fees) : null,
    markedNetUsd: filled > 0n && (leftover === 0n || mark !== undefined)
      ? quoteUsd(proceeds - spent - fees + leftover * (mark ?? 0n) / scale) : null };
}

function aggregate(windows: ExecutionStudyResult[]): ExecutionStudyResult {
  const sum = (select: (window: ExecutionStudyResult) => number) => windows.reduce((total, window) => total + select(window), 0);
  const traded = windows.some(window => window.filledBase > 0);
  const marked = traded && windows.every(window => window.filledBase === 0 || window.markedNetUsd !== null);
  return { requestedBase: sum(window => window.requestedBase), filledBase: sum(window => window.filledBase),
    exitedBase: sum(window => window.exitedBase), peakLeftoverBase: Math.max(0, ...windows.map(window => window.peakLeftoverBase)),
    windowsWithLeftover: sum(window => window.windowsWithLeftover), blockedOrders: sum(window => window.blockedOrders),
    feesUsd: sum(window => window.feesUsd), realizedNetUsd: traded ? sum(window => window.realizedNetUsd ?? 0) : null,
    markedNetUsd: marked ? sum(window => window.markedNetUsd ?? 0) : null };
}

export async function compareSolExecution(folder: string, trial: ThesisTrial): Promise<ExecutionStudy> {
  if (!isVerifiedPrivateRound(trial) || trial.report.market !== 'SOL-PERP') {
    throw new Error('Select a verified SOL-PERP forward paper round.');
  }
  const { execution, variants, report, commitment } = trial;
  const lab = await loadStrategyLab(folder, execution, execution.marketRules, report.market, report.entryCutoffAt);
  const drafts = variants.map(variant => variant.draft);
  const original = lab.evaluate(drafts, commitment, trial.lockedAt);
  if (JSON.stringify(original) !== JSON.stringify(report)) {
    throw new Error('The saved SOL tape did not reproduce its locked paper report.');
  }
  const { scale, windows } = lab.compareExecution(drafts, policy.slices, policy.intervalMs);
  return { protocol: 'sol-paper-execution-comparison-v1', market: 'SOL-PERP', tapeId: report.tapeId, commitment,
    notionalUsd: execution.notionalUsd, cutoffMs: report.bookMaxAgeMs, capBps: execution.capBps, holdMs: execution.holdMs, ...policy,
    variants: variants.map((variant, index) => {
      const rows = windows.map(({ startAt, variants }) => {
        const signal = variants[index];
        if (!signal) return { startAt, signalAt: null };
        const { signalAt, target, mark, immediate, sliced, slicedExit } = signal;
        return { startAt, signalAt, immediate: result(target, immediate, mark, scale), sliced: result(target, sliced, mark, scale),
          slicedExit: result(target, slicedExit, mark, scale) };
      });
      return { reference: labVariantRef(variant.draft), name: variant.name, fingerprint: variant.ruleFingerprint!,
        immediate: aggregate(rows.flatMap(row => row.immediate ?? [])), sliced: aggregate(rows.flatMap(row => row.sliced ?? [])),
        slicedExit: aggregate(rows.flatMap(row => row.slicedExit ?? [])), windows: rows };
    }) };
}
