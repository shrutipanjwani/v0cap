export const topicGroups = [
  { title: 'Getting started', topics: [['quickstart', 'First paper run'], ['templates', 'Strategy templates']] },
  { title: 'Market research', topics: [['terminal', 'Markets'], ['market-data', 'Market data & signals']] },
  { title: 'Simulation', topics: [['replay', 'Tick replay'], ['results', 'Arena rankings']] },
  { title: 'Workspace', topics: [['visibility', 'Publishing results'], ['privacy', 'Privacy & collateral'], ['access', 'Agent access']] },
] as const;

export const docsGroups = [
  { title: 'Start Here', topics: [['', 'Overview'], ...topicGroups[0].topics] },
  ...topicGroups.slice(1),
] as const;

export const pages = docsGroups.flatMap(group => group.topics.map(([id,title]) => ({
  id, title, group: group.title, href: id ? '/docs/' + id : '/docs',
})));
export type Topic = typeof topicGroups[number]['topics'][number][0];
