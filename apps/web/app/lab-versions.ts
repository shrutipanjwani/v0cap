import type { LabKind, LabReport } from '@market-reps/arena-contract';

export type LabVersion = { number: number; report: LabReport };
export type LabVersions = { latest: LabVersion; previous?: LabVersion };

export const labStorageKey = 'v0cap.lab.replays.v1';

function isVersion(value: LabVersion | undefined): value is LabVersion {
  if (!value || !Number.isSafeInteger(value.number) || value.number < 0) return false;
  const report = value.report;
  return report?.protocol === 'strategy-lab-replay-v1' && Array.isArray(report.series) && report.series.length === 5 &&
    Array.isArray(report.windows) && typeof report.tapeId === 'string' && Boolean(report.context);
}

export function readLabVersions(): LabVersions | undefined {
  try {
    const raw = localStorage.getItem(labStorageKey);
    if (!raw) return;
    const versions = JSON.parse(raw) as LabVersions;
    if (isVersion(versions?.latest)) return { latest: versions.latest, ...(isVersion(versions.previous) && { previous: versions.previous }) };
  } catch { return undefined; }
}

export function nextLabVersion(versions: LabVersions | undefined, report: LabReport): LabVersions {
  if (!versions) return { latest: { number: 0, report } };
  const { latest, previous } = versions;
  const revised = latest.report.series.some(({ draft }) => report.series.find(row => row.draft.kind === draft.kind)?.draft.threshold !== draft.threshold);
  if (!revised && latest.report.tapeId === report.tapeId) return { latest: { number: latest.number, report }, previous };
  return { latest: { number: latest.number + 1, report }, previous: latest };
}

export function compareLabVersions(previous: LabReport, latest: LabReport, kind: LabKind) {
  if (previous.tapeId !== latest.tapeId || previous.windowMs !== latest.windowMs) return;
  const earlier = new Map(previous.windows.filter(window => window.comparable).map(window => [window.startAt, window]));
  let matched = 0;
  let deltaUsd = 0;
  for (const window of latest.windows) {
    if (!window.comparable) continue;
    const before = earlier.get(window.startAt)?.decisions.find(decision => decision.kind === kind);
    const after = window.decisions.find(decision => decision.kind === kind);
    if (!before || !after || before.result === 'unscored' || after.result === 'unscored') continue;
    matched++;
    deltaUsd += (after.netPnlUsd ?? 0) - (before.netPnlUsd ?? 0);
  }
  return matched ? { matched, deltaUsd } : undefined;
}
