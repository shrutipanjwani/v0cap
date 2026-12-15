import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {type OfficialStrategy} from '@market-reps/arena-contract';
import {parseLabDraft} from './lab-authoring.ts';
import {loadStrategyLab,parsePerpStrategySpec} from './strategy-evaluation.ts';

const tapes=new Map<string,ReturnType<typeof loadStrategyLab>>();
async function loadTape(market:OfficialStrategy['market'],holdout:boolean) {
  const file=new URL('../fixtures/catalog-'+market.slice(0,-5).toLowerCase()+(holdout?'-holdout':'')+'.json.gz',import.meta.url);
  const archive:Record<string,string>=JSON.parse(gunzipSync(await readFile(file)).toString());
  const spec=parsePerpStrategySpec(JSON.parse(await readFile(new URL('../perp-strategy-example.json',import.meta.url),'utf8')));
  const folder=await mkdtemp(join(tmpdir(),'v0cap-catalog-'));
  try {
    for(const filename of ['phoenix.ndjson','phoenix-fills.ndjson','phoenix-live-fills.ndjson','perp-context.json','phoenix-market-rules.json','market-events.ndjson','phoenix-basis.ndjson'])
      if(archive[filename]!==undefined) await writeFile(join(folder,filename),archive[filename]);
    return await loadStrategyLab(folder,spec,undefined,market);
  } finally {await rm(folder,{recursive:true,force:true});}
}
export async function replayCatalogRule(strategy:OfficialStrategy,threshold=strategy.draft.threshold, control=false, holdout=false) {
  const key=strategy.market+(holdout?'/holdout':'');
  let tape=tapes.get(key);
  if(!tape){tape=loadTape(strategy.market,holdout).catch(error=>{tapes.delete(key);throw error;});tapes.set(key,tape);}
  const source=await tape;
  const draft=parseLabDraft(control && strategy.control ? strategy.control : {...strategy.draft,threshold});
  const commitment=createHash('sha256').update(JSON.stringify([source.tapeId,strategy.market,draft])).digest('hex');
  const report=source.evaluate([draft],commitment,Date.now(),undefined,undefined,true);
  const row=report.series[0];
  return {netUsd:row.netPnlUsd,closed:row.closed,feesUsd:row.feesUsd,unscored:report.windows.filter(w=>w.decisions[0].result==='unscored').length,
    startedAt:report.startedAt,windows:report.windows.length,tapeId:report.tapeId,curve:row.cumulativeUsd,commitment};
}
