import { createHash } from 'node:crypto';
import type { ArenaFork, ArenaSimulation, ThesisTrial } from '@market-reps/arena-contract';
import { ageMs, hasFill, paperReturn, labVariantRef, remainingLabExposure } from '@market-reps/arena-contract';
import type { openTheses } from './thesis-store.ts';

const digest = (...fields: unknown[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 24);

export function listArenaSimulations(store: ReturnType<typeof openTheses>, ids: string[], continuous?: (id:string)=>ArenaSimulation[]): ArenaSimulation[] {
  const rows: ArenaSimulation[] = [];
  for (const id of ids) {
    const thesis = store.get(id)?.thesis;
    if (!thesis) continue;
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
          mode: 'Replay', startedAt:report.startedAt,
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
          mode: 'Forward', startedAt:trial.lockedAt, paperSizeUsd:trial.execution?.notionalUsd,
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
    const publications = store.publications();
    const allowed = new Map<string, Set<string>>();
    for (const {thesis, run} of publications) {
      if (!allowed.has(thesis)) allowed.set(thesis, new Set());
      allowed.get(thesis)!.add(run);
    }
    const active: ArenaSimulation[] = [];
    for (const [thesis, ids] of allowed)
      active.push(...continuous(thesis, 'active').filter(row => ids.has(row.id)));
    const nextKey = JSON.stringify([publications, active.map(row => row.id)]);
    if (nextKey !== key || Date.now() >= refreshAt) {
      history = [];
      for (const [thesis, ids] of allowed)
        history.push(...listArenaSimulations(store, [thesis], id => continuous(id, 'finished')).filter(row => ids.has(row.id)));
      key = nextKey;
      refreshAt = Date.now() + 15000;
    }
    const rows=[...active,...history];
    const forks = new Map<string,ArenaFork>(publications.filter(p=>p.forkJson).map(p=>[p.run,JSON.parse(p.forkJson!)]));
    const privateIds = new Set(publications.filter(p => p.scoreOnly).map(p => p.run));
    const namedIds = new Set(rows.filter(row => !privateIds.has(row.id)).map(row => row.id));
    const templates = new Map(store.sharedTemplates().map(t => [t.id,t]));
    return rows.map((row):ArenaSimulation => {
      if (privateIds.has(row.id)) {
        const id = digest('private-score',row.id);
        const elapsed = ageMs(row,Date.now());
        return {id, cohort:id, label:'Private strategy', market:'', mode:row.mode, status:row.status,
          trades:row.trades, drawdownPct:row.drawdownPct, sharpe:row.sharpe,
          privateScore:{returnPct:paperReturn(row),hasFill:hasFill(row),ageMs:elapsed===null?null:Math.floor(elapsed/60000)*60000},
          curve:[], pnl:null, drawdown:null, funding:false, eligible:false};
      }
      const template = templates.get(row.id);
      const fork = forks.get(row.id);
      return {...row,...(template && {label:template.label}),
        ...(fork && {fork,label:fork.label}),
        ...(row.experiment?.controlId && !namedIds.has(row.experiment.controlId) && {experiment:{...row.experiment,controlId:null}})};
    });
  };
}
