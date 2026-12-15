import { capital, paperReturn, type ArenaSimulation } from '@market-reps/arena-contract';

export type Lane = { run: ArenaSimulation; score: number; points: number[] };
export type Field = { lanes: Lane[]; count: number; returns: boolean; low: number; high: number };

// The horizontal axis counts priced observations. An outage contributes no
// samples or elapsed time. Terminal retains the original wall-clock gaps.
function history(run: ArenaSimulation, score: number): number[] {
  const scale = 100 / capital(run)!;
  const archive = run.equityHistory ?? [];
  const marks = archive.length ? archive : run.equity ?? [];
  const points: number[] = [];
  if (run.startedAt && marks.length && marks[0].at - run.startedAt <= (archive.length ? 120000 : 15000)) {
    points.push(0);
  }
  for (const mark of marks) {
    if (mark.netUsd != null && Number.isFinite(mark.netUsd)) points.push(mark.netUsd * scale);
  }
  const last = run.equity?.at(-1);
  if (last && last.netUsd != null && (last.at > (marks.at(-1)?.at ?? 0) || marks.at(-1)?.netUsd == null)) {
    points.push(score);
  }
  return points;
}

export function heroField(rows: ArenaSimulation[], recorded: boolean): Field {
  const visible = rows.filter(run => !run.privateScore);
  const marked = recorded ? [] : visible.flatMap(run => {
    const score = paperReturn(run);
    return score != null && Number.isFinite(score) && (run.equityHistory?.length || run.equity?.length)
      ? [{ run, score }] : [];
  });
  const returns = marked.length > 0;
  const ranked = (returns ? marked : visible.flatMap(run =>
    run.pnl != null && Number.isFinite(run.pnl) && run.curve.length ? [{ run, score: run.pnl }] : []
  )).sort((a,b) => b.score - a.score || a.run.id.localeCompare(b.run.id));

  // Bound drawing cost at large field sizes. Keep the podium plus a sample
  // across the remaining ranks, including the lowest return.
  const lanes: Lane[] = [];
  const limit = Math.min(32, ranked.length);
  let low = 0, high = 0;
  for (let i = 0; i < limit; i++) {
    const index = i < 3 || ranked.length === limit ? i : 3 + Math.round((i - 3) * (ranked.length - 4) / (limit - 4));
    const { run, score } = ranked[index];
    const points = returns ? history(run, score) : run.curve;
    if (!points.length) continue;
    for (const value of points) {
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
    lanes.push({ run, score, points });
  }
  return { lanes, count: ranked.length, returns, low, high };
}
