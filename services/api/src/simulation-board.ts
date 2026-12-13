import { createHash } from 'node:crypto';
import type { ArenaSimulation, ThesisTrial } from '@market-reps/arena-contract';
import { labVariantRef, remainingLabExposure } from '@market-reps/arena-contract';
import type { openTheses } from './thesis-store.ts';

const digest = (...fields: unknown[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 24);

export function listArenaSimulations(store: ReturnType<typeof openTheses>, continuous?: (id:string)=>ArenaSimulation[], ids = store.publicIds()): ArenaSimulation[] {
  const rows: ArenaSimulation[] = [];
  for (const id of ids) {
    const thesis = store.get(id)?.thesis;
    if (thesis?.visibility !== 'public') continue;
    if (continuous) rows.push(...continuous(id));
    const market = thesis.market ?? 'SOL-PERP';
    for (const replay of store.completedReplays(thesis)) {
      const report = replay.report;
      for (const [i, s] of report.series.entries())
        rows.push({
          id: digest(id, report.commitment, i),
          agent: replay.variants.find(v => labVariantRef(v.draft) === labVariantRef(s.draft))?.agent,
          label:
            replay.variants.find((v) => labVariantRef(v.draft) === labVariantRef(s.draft))?.name ??
            'Variant ' + (i + 1),
          market,
          mode: 'Replay',
          cohort: digest('replay', report.tapeId, report.commitment),
          status: 'Recorded',
          curve: s.cumulativeUsd,
          pnl: s.netPnlUsd,
          trades: s.closed,
          drawdown: s.drawdownUsd,
          funding: false,
          eligible:
            s.closed > 0 &&
            s.netPnlUsd !== null &&
            report.comparableWindows > 0 &&
            !report.windows.some((window) =>
              window.decisions.some((d) => labVariantRef(d) === labVariantRef(s.draft) && remainingLabExposure(d) > 0),
            ),
        });
    }
    const trials = new Map<string, ThesisTrial>(store.completedTrials(thesis).map((t) => [t.id, t]));
    if (thesis.trial) trials.set(thesis.trial.id, thesis.trial);
    for (const trial of trials.values()) {
      const paper = trial.status === 'complete' ? store.paperRun(id, trial) : undefined;
      const funded = paper ? store.runFunding(id, trial, paper) : undefined;
      const ledger = funded ?? paper;
      for (const [i, v] of trial.variants.entries()) {
        const r = ledger?.variants.find((row) => row.ruleFingerprint === v.ruleFingerprint);
        const unit = Number(ledger?.quoteLotsPerUsd ?? 1000000);
        const priced = !!r && BigInt(r.filledEntryBaseLots) > 0n;
        rows.push({
          id: digest(id, trial.commitment, i),
          label: v.name,
          agent:v.agent,
          market,
          mode: 'Forward',
          cohort: digest('forward', trial.commitment, ledger?.accountedThrough),
          status:
            trial.status === 'recording'
              ? 'Recording'
              : trial.status === 'failed'
                ? 'Failed'
                : !ledger
                  ? 'Awaiting ledger'
                  : funded
                    ? 'Reconciled'
                    : 'Funding pending',
          curve: r ? [0, ...r.windows.map((w) => Number(w.realizedNetQuoteLots) / unit)] : [],
          pnl: priced ? Number(r.realizedNetQuoteLots) / unit : null,
          trades: r?.closedPositions ?? 0,
          drawdown: priced ? Number(r.realizedDrawdownQuoteLots) / unit : null,
          funding: !!funded,
          eligible: !!funded && priced && r.closedPositions > 0 && BigInt(r.endingPositionBaseLots) === 0n,
        });
      }
    }
  }
  return rows;
}

export function publicSimulationSnapshot(
  store: ReturnType<typeof openTheses>,
  continuous: (id: string, phase: 'active' | 'finished') => ArenaSimulation[],
) {
  let key = '';
  let refreshAt = 0;
  let history: ArenaSimulation[] = [];
  return () => {
    const revisions = store.publicRevisions();
    const ids = revisions.map(row => String(row.id));
    const active = ids.flatMap(id => continuous(id, 'active'));
    const nextKey = JSON.stringify([revisions, active.map(row => row.id)]);
    if (nextKey !== key || Date.now() >= refreshAt) {
      history = listArenaSimulations(store, id => continuous(id, 'finished'), ids);
      key = nextKey;
      refreshAt = Date.now() + 15000;
    }
    return [...active, ...history];
  };
}
