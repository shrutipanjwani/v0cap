// Regenerate the landing illustration with node services/api/src/export-prompt-replays.ts.
// Only the controlled fixture and checked-in Phoenix tapes belong in this public export.
import {readFileSync, writeFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {btcSettings, dispersionDemo, type BtcPreset} from '@market-reps/arena-contract';
import {btcArtifacts} from './btc-artifacts.ts';
import {dispersionReplay} from './dispersion-replay.ts';
import {parsePerpStrategySpec} from './strategy-evaluation.ts';

function series(samples: {at:number; value:number|null}[], end:number, final:number|null) {
  const points = [...samples];
  if (points.at(-1)?.at === end) points.pop();
  points.push({at:end, value:final});
  return points.map(({at,value}) => {
    if (value === null || !Number.isFinite(value)) throw Error('Missing paper mark at '+at);
    return [at - samples[0].at, Number(value.toFixed(6))];
  });
}

const defaults = JSON.parse(readFileSync(new URL('../perp-strategy-example.json',import.meta.url),'utf8'));
const {run} = dispersionReplay(dispersionDemo,parsePerpStrategySpec(defaults));
const sol = {
  plan: dispersionDemo,
  rows: run.summary.variants.map((r,i) => ({
    setting: dispersionDemo.limitsBps[i],
    fills: r.fills,
    points: series(r.equityHistory.map(s => ({at:s.at,value:s.netUsd})),r.equityHistory.at(-1)!.at,r.netUsd),
  })),
};

const db = new DatabaseSync(':memory:');
try {
  const runner = btcArtifacts(db);
  const btc = {};
  for (const preset of Object.keys(btcSettings) as BtcPreset[]) {
    const {plan,summary} = await runner.replay({market:'BTC-PERP',preset,values:[...btcSettings[preset].values],notionalUsd:dispersionDemo.notionalUsd});
    const rows = summary.variants.map((r,i) => ({
      setting: plan.values[i],
      fills: r.fills,
      points: series(r.samples,summary.lastAt,preset==='twap' ? r.shortfallUsd : r.netUsd),
    }));
    Object.assign(btc,{[preset]:{plan,rows}});
  }
  writeFileSync(new URL('../../../apps/web/app/prompt-replays.json',import.meta.url), JSON.stringify({sol,...btc})+'\n');
} finally {
  db.close();
}
