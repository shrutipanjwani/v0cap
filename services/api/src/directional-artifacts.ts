import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { compileFunction } from 'node:vm';
import { document, sha256 } from '@market-reps/execution';
import type { continuousLock, startDirectionalShadow } from './directional-shadow.ts';

type Runtime = { continuousLock: typeof continuousLock; startDirectionalShadow: typeof startDirectionalShadow };
type Source = Parameters<typeof continuousLock>[0];
export type DirectionalArtifacts = { runtimeSha256: string; strategyDigests: string[] };
const require = createRequire(import.meta.url);
let installed: string | undefined;

function installedRuntime() {
  if (installed !== undefined) return installed;
  const bundled = new URL('./directional-runtime.cjs', import.meta.url);
  installed = import.meta.url.endsWith('.js') ? readFileSync(bundled, 'utf8') : execFileSync(
    fileURLToPath(new URL('../../../node_modules/.bin/bun', import.meta.url)),
    ['build', 'services/api/src/directional-shadow.ts', '--target=node', '--format=cjs'],
    { cwd: fileURLToPath(new URL('../../../', import.meta.url)), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
  );
  return installed;
}

export function directionalArtifacts(db: DatabaseSync) {
  const cache = new Map<string, Runtime>();
  function read(digest: string) {
    const row = db.prepare('SELECT content FROM directional_artifacts WHERE digest=?').get(digest);
    if (typeof row?.content !== 'string' || sha256(row.content) !== digest) throw Error('Frozen directional artifact failed integrity verification.');
    return row.content;
  }
  function runtime(digest: string) {
    const cached = cache.get(digest);
    if (cached) return cached;
    const body = read(digest);
    const module = {exports: {} as Runtime};
    compileFunction(body, ['module', 'exports', 'require'])(module, module.exports, require);
    cache.set(digest, module.exports);
    return module.exports;
  }
  function manifest(engine: Runtime, source: Source, variant: Source['variants'][number], runtimeSha256: string) {
    const {capBps, holdMs, latencyMs, notionalUsd, bookMaxAgeMs, market, marketRules} = source.execution!;
    const {symbol, baseLotsDecimals, tickSize, takerFee} = marketRules!;
    return document({schema:'v0cap-directional-strategy-v1', runtimeSha256,
      graph:engine.continuousLock({...source, variants:[variant]}).signalGraph,
      execution:{...(variant.draft.direction && {direction:variant.draft.direction}),market,capBps,holdMs,latencyMs,notionalUsd,bookMaxAgeMs,symbol,baseLotsDecimals,tickSize,takerFee}});
  }
  function freeze(source: Source, pinnedRuntime?:string): DirectionalArtifacts {
    const insert = db.prepare('INSERT OR IGNORE INTO directional_artifacts(digest,content) VALUES(?,?)');
    function store(content: string) {
      const digest = sha256(content);
      insert.run(digest, content);
      return digest;
    }
    const runtimeSha256 = pinnedRuntime ?? store(installedRuntime());
    const engine = runtime(runtimeSha256);
    return {runtimeSha256, strategyDigests:source.variants.map(v=>store(manifest(engine,source,v,runtimeSha256)))};
  }
  function load(source: Source, frozen: DirectionalArtifacts) {
    const engine = runtime(frozen.runtimeSha256);
    if (source.variants.length !== frozen.strategyDigests.length ||
        source.variants.some((v,i)=>read(frozen.strategyDigests[i]) !== manifest(engine,source,v,frozen.runtimeSha256)))
      throw Error('Frozen directional strategy does not match this run.');
    return engine;
  }
  return {freeze,load};
}
