import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {compileFunction} from 'node:vm';
import {createRequire} from 'node:module';
import type {DatabaseSync} from 'node:sqlite';
import {gunzipSync} from 'node:zlib';
import {document,sha256} from '@market-reps/execution';
import type {BtcExperiment} from '@market-reps/arena-contract';
import type {btcAccount} from './btc-account.ts';
import {runnerTape} from './strategy-runners.ts';
import type {loadExecutionExperiment} from './twap-comparison.ts';

export function btcArtifacts(db:DatabaseSync){
  db.exec('CREATE TABLE IF NOT EXISTS btc_runtimes(digest TEXT PRIMARY KEY, body TEXT NOT NULL) STRICT');
  let current:string|undefined;
  const engines=new Map<string,typeof btcAccount>();
  function freeze(input:BtcExperiment){
    // A landing replay may pin the bundled runtime before this database has seen a replay.
    if(!current && (!input.runtimeSha256 || !db.prepare('SELECT 1 FROM btc_runtimes WHERE digest=?').get(input.runtimeSha256))){
      const code=import.meta.url.endsWith('.js')?readFileSync(new URL('./btc-runtime.cjs',import.meta.url),'utf8'):
        execFileSync(fileURLToPath(new URL('../../../node_modules/.bin/bun',import.meta.url)),['build','services/api/src/btc-account.ts','--format=cjs','--target=node'],{cwd:fileURLToPath(new URL('../../../',import.meta.url)),encoding:'utf8',maxBuffer:8*1024*1024});
      const digest=sha256(code);
      db.prepare('INSERT OR IGNORE INTO btc_runtimes VALUES(?,?)').run(digest,code);current=digest;
    }
    const runtimeSha256=input.runtimeSha256??current!;
    if(!engines.has(runtimeSha256)){
      const row=db.prepare('SELECT body FROM btc_runtimes WHERE digest=?').get(runtimeSha256);
      if(typeof row?.body!=='string'||sha256(row.body)!==runtimeSha256)throw Object.assign(Error('The selected BTC replay version is unavailable.'),{statusCode:409});
      const module={exports:{} as {btcAccount:typeof btcAccount}};
      compileFunction(row.body,['module','exports','require'])(module,module.exports,createRequire(import.meta.url));
      engines.set(runtimeSha256,module.exports.btcAccount);
    }
    const plan={...input,runtimeSha256};
    const digests=input.values.map(value=>sha256(document({runtimeSha256,preset:plan.preset,market:plan.market,notionalUsd:plan.notionalUsd,value})));
    return {plan,digests,open:engines.get(runtimeSha256)!};
  }
  async function replay(input:BtcExperiment){
    const {plan,digests,open}=freeze(input),tape=await runnerTape();
    if(plan.preset!=='twap'){
      const account=open(plan,tape.rules,tape.events[0].at,digests);
      for(const event of tape.events)account.ingest(event);
      return {plan,digests,summary:account.summary()};
    }
    const fixture:Awaited<ReturnType<typeof loadExecutionExperiment>>=JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/btc-execution.json.gz',import.meta.url))).toString());
    const {parent,frames}=fixture;
    const account=open(plan,{...tape.rules,tickSize:parent.tickSize,baseLotsDecimals:parent.baseLotsDecimals,takerFee:parent.takerFee},parent.start,digests);
    const first=frames.filter(f=>f.at<=parent.start).at(-1);
    if(!first?.book||parent.start-first.at>parent.bookMaxAgeMs)throw Error('Missing archived parent decision book.');
    account.ingest({kind:'book',at:parent.start,book:first.book});
    for(const f of frames)if(f.at>parent.start)account.ingest(f.book?{kind:'book',at:f.at,book:f.book}:{kind:'book-gap',at:f.at});
    account.ingest({kind:'timer',at:parent.deadline});
    return {plan,digests,summary:account.summary()};
  }
  return {freeze,replay};
}
