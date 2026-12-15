import type { ArenaDecision } from '@market-reps/arena-contract';
import type { openContinuousPaper } from './continuous-paper.ts';
import type { openTheses } from './thesis-store.ts';

export function sharedDecisions(store:ReturnType<typeof openTheses>, paper:ReturnType<typeof openContinuousPaper>, variant?:string, sequence?:number) {
  const publications = new Set(store.publications().map(p => p.run));
  const templates = store.sharedTemplates().filter(t => publications.has(t.id));
  const target = variant && templates.find(t => t.id === variant);
  if (variant && !target) return [];
  const groups = new Map<string,typeof templates>();
  for (const template of templates) {
    if (target && template.run !== target.run) continue;
    const group = groups.get(template.run) ?? [];
    group.push(template);
    groups.set(template.run,group);
  }
  const result:ArenaDecision[] = [];
  for (const [run, group] of groups) {
    const page = paper.ledger(group[0].thesis, run, sequence === undefined ? Number.MAX_SAFE_INTEGER : sequence + 1);
    const visible = new Map(group.map(t => [t.reference, t]));
    for (const entry of page?.entries ?? []) {
      if (sequence !== undefined && entry.sequence !== sequence) continue;
      const readings:ArenaDecision['readings'] = [];
      for (const [index, d] of (entry.changes.decisions ?? []).entries()) {
        const template = visible.get(d.reference);
        if (!template) continue;
        const leg = entry.changes.windows?.[0]?.actions[index];
        const action = leg === 'enter' ? 'Entered' : leg === 'exit' ? 'Exited' :
          d.action.startsWith('Price dispersion above ') ? 'Skipped' : 'Held';
        readings.push({id:template.id, label:template.label, action, reason:d.action});
      }
      if (readings.length && (sequence !== undefined || readings.some(r => r.action !== 'Held')))
        result.push({sequence:entry.sequence, at:entry.at, market:'SOL-PERP', readings});
    }
  }
  return result.sort((a,b) => b.at-a.at).slice(0,8);
}
