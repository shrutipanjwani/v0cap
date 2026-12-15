import { positionHistory } from './paper-workspace.ts';
import { marketUpdates, packetTrace, updatesFor } from './packet-trace.ts';
import { createHash, randomUUID } from 'node:crypto';
import { setImmediate as yieldToFeed } from 'node:timers/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { serialize, deserialize } from 'node:v8';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import {observeEquity,hourlySharpe,type EquityBook} from './arena-equity.ts';
import { archivePaperSegments, openPaperArchive, paperHotWindowMs } from './paper-archive.ts';
import { breakoutGraphVersion } from '@market-reps/execution/phoenix';
import { btcSettings, labVariantRef } from '@market-reps/arena-contract';
import type { ArenaFork, ArenaMarket, ArenaSimulation, ThesisTrial } from '@market-reps/arena-contract';
import { continuousLock, residualExitPolicy, startDirectionalShadow } from './directional-shadow.ts';
import type { DirectionalShadowInput } from './directional-shadow.ts';

import {btcArtifacts} from './btc-artifacts.ts';
import type {RunnerMarket} from '@market-reps/execution/phoenix';
import type {BtcExperiment} from '@market-reps/arena-contract';
import { directionalArtifacts, type DirectionalArtifacts } from './directional-artifacts.ts';
import { dispersionAttribution } from './dispersion-attribution.ts';
import { breakoutVariants } from './frozen-variants.ts';
import { solCohortAccount } from './sol-cohort-paper.ts';
import { breakoutPair, breakoutPairPreset, pairTitles, solCohortNames, solCohortVersion } from './sol-cohort-signals.ts';

type Source = Parameters<typeof continuousLock>[0] & { startingCapitalUsd?:number; btc?:BtcExperiment; agent?: import('@market-reps/arena-contract').AgentCredit; hypothesisTitle?:string; showcase?: typeof solCohortVersion | typeof breakoutPairPreset };
export function minuteExecution(execution: NonNullable<Source['execution']>) {
  return { ...execution, capBps: 5, holdMs: 900_000, latencyMs: 250 };
}
type DirectionalLock = ReturnType<typeof continuousLock> & { artifacts?: DirectionalArtifacts };
type BtcLock={protocol:'btc-paper-v1';startedAt:number;sourceJson:string;digests:string[];artifacts?:never};
type Lock = DirectionalLock | BtcLock | { protocol: typeof solCohortVersion; startedAt: number; sourceJson: string; names: readonly string[] };
function strategyNames(lock:Lock){
  const source:Source=JSON.parse(lock.sourceJson);
  if(lock.protocol==='btc-paper-v1'){
    const plan=source.btc!;
    return lock.digests.map((reference,i)=>({reference,name:btcSettings[plan.preset].name+' · '+plan.values[i]+' '+btcSettings[plan.preset].parameter}));
  }
  if(lock.protocol===solCohortVersion)return lock.names.map(reference=>({reference,name:reference}));
  return source.variants.map(v=>({reference:labVariantRef(v.draft),name:v.name}));
}
function openAccount(lock: Lock, artifacts: ReturnType<typeof directionalArtifacts>, btc: ReturnType<typeof btcArtifacts>, saved?: { state: AccountCheckpoint } | { state: ReturnType<ReturnType<typeof solCohortAccount>['checkpoint']> }) {
  if(lock.protocol==='btc-paper-v1'){
    const source=JSON.parse(lock.sourceJson) as Source;
    const frozen=btc.freeze(source.btc!);
    if(JSON.stringify(frozen.digests)!==JSON.stringify(lock.digests))throw Error('BTC strategy digest mismatch.');
    return frozen.open(frozen.plan,source.execution!.marketRules as RunnerMarket,lock.startedAt,frozen.digests);
  }
  if (lock.protocol === solCohortVersion) {
    const source = JSON.parse(lock.sourceJson) as Source;
    const pair = source.showcase===breakoutPairPreset;
    const names = pair?breakoutPair:solCohortNames;
    if (JSON.stringify(lock.names) !== JSON.stringify(names)) throw Error('Unknown SOL cohort rules.');
    return solCohortAccount(lock.startedAt,source.execution!.marketRules! as Rules & {makerFee:number},
      saved?.state as ReturnType<ReturnType<typeof solCohortAccount>['checkpoint']> | undefined,{experimentId:source.id,names,notional:source.execution!.notionalUsd,pair});
  }
  const {artifacts: frozen, ...programLock} = lock;
  const runtime = frozen && artifacts.load(JSON.parse(lock.sourceJson), frozen);
  return directionalPaperAccount(programLock,saved?.state as AccountCheckpoint | undefined,runtime?.startDirectionalShadow);
}
type Rules = NonNullable<NonNullable<Source['execution']>['marketRules']>;
export type MarketFeed = (
  market: ArenaMarket,
  rules: Rules,
  stop: AbortSignal,
  publish: (event: DirectionalShadowInput, at: number) => void,
  needsContext: () => boolean,
  nextFunding: () => number,
  lastContextAt?: () => number,
) => Promise<void>;
const hour = 3_600_000;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

function initialRows(source: Source) {
  return source.variants.map((v) => ({
    name: v.name,
    reference: labVariantRef(v.draft),
    ruleHash: v.ruleFingerprint,
    ...(v.draft.lookbackMs && {windows: 0, tradedWindows: 0}),
    fills: 0,
    skips: 0,
    closed: 0,
    positionLots: '0',
    fees: 0n,
    cash: 0n,
    funding: 0n,
    closedNet: 0n,
    curve: [0],
    equityHistory: [] as {at:number; netUsd:number|null}[],
    equity: [] as {at:number; netUsd:number|null}[],
    lastDecision: '',
  }));
}
type AccountCheckpoint = {
  engine: ReturnType<ReturnType<typeof startDirectionalShadow>['checkpoint']>;
  rows: ReturnType<typeof initialRows>; sampleAt: number; sampleInterval: number;
  lastBookAt: number | null; mid: number | null; gaps: number; lastAt: number; fundingHours: number[];
};
export function directionalPaperAccount(lock: DirectionalLock, saved?: AccountCheckpoint, start = startDirectionalShadow) {
  const source = JSON.parse(lock.sourceJson) as Source;
  const minuteWindow = lock.signalGraph.version === breakoutGraphVersion;
  const engine = start(lock, undefined, saved?.engine);
  const units = 10 ** source.execution!.marketRules!.baseLotsDecimals;
  const rows = saved?.rows ?? initialRows(source);
  let sampleAt = saved?.sampleAt ?? source.lockedAt + 60000,
    sampleInterval = saved?.sampleInterval ?? 60000;
  // Keep one observed mark per minute. A minute containing a missing mark
  // stays a gap in the coarse chart. Recent quotes retain full resolution.
  function archiveMark(points:typeof rows[number]['equity'], sample:typeof points[number]) {
    const prior=points.at(-1);
    if (prior && Math.floor(prior.at/60000)===Math.floor(sample.at/60000)) {
      if (prior.netUsd!==null) points[points.length-1]=sample;
    } else points.push(sample);
    while (points[0].at < sample.at - 86400000) points.shift();
  }
  for (const row of rows) {
    row.equity ??= [];
    if (!row.equityHistory) {
      row.equityHistory=[];
      for(const sample of row.equity) archiveMark(row.equityHistory,sample);
    }
  }
  let lastEquityAt = rows[0].equity.at(-1)?.at ?? -Infinity;
  const byRef = new Map(rows.map((row) => [row.reference, row]));
  let lastBookAt = saved?.lastBookAt ?? null,
    mid = saved?.mid ?? null,
    gaps = saved?.gaps ?? 0,
    lastAt = saved?.lastAt ?? source.lockedAt;
  const fundingHours = new Set<number>(saved?.fundingHours);
  function missingFundingCount() {
    return Math.max(0, Math.floor(lastAt / hour) - Math.floor(source.lockedAt / hour) - fundingHours.size);
  }
  function markedNet(row: typeof rows[number], missingFunding: number) {
    if (missingFunding) return null;
    const cashNet = Number(row.cash - row.fees + row.funding) / 1e6;
    const position = Number(row.positionLots) / units;
    if (!position) return cashNet;
    return mid !== null && lastBookAt !== null && lastAt - lastBookAt <= 1000 ? cashNet + position * mid : null;
  }
  return {
    trace:()=>engine.trace?.()??[],
    checkpoint(): AccountCheckpoint {
      return { engine: engine.checkpoint(), rows, sampleAt, sampleInterval, lastBookAt, mid, gaps, lastAt, fundingHours: [...fundingHours] };
    },
    apply(event: DirectionalShadowInput, at: number) {
      const packet = engine.next(minuteWindow && event.kind === 'book' ? {...event, observedAt:at} : event, at);
      engine.ingest(packet);
      lastAt = packet.receivedAt;
      if (event.kind === 'book') {
        lastBookAt = lastAt;
        mid =
          event.book.bids[0]?.[0] > 0 && event.book.asks[0]?.[0] > event.book.bids[0][0] ? (event.book.bids[0][0] + event.book.asks[0][0]) / 2 : null;
      }
      if (event.kind === 'book' && minuteWindow && engine.inspect().lastBookAt === null) {
        mid = null;
        lastBookAt = null;
      }
      if (event.kind === 'book-gap') {
        gaps++;
        mid = null;
        if (minuteWindow) lastBookAt = null;
      }
      if (event.kind === 'funding') fundingHours.add(event.effectiveAt);
      const delta = engine.takeContinuousChanges();
      for (const decision of delta.decisions) {
        const row = byRef.get(decision.reference)!;
        row.lastDecision = decision.action;
        if (row.windows !== undefined) {
          row.windows++;
          if (!delta.intents.some(order => order.reference === row.reference) && decision.action !== 'Holding position' && decision.action !== 'Order pending') row.skips++;
        }
        if (
          decision.action === 'rule-skip' ||
          decision.action === 'base-rule-missed' ||
          decision.action === 'below-momentum'
        )
          row.skips++;
      }
      for (const fill of delta.accounts) {
        const row = byRef.get(fill.reference)!;
        row.fills += Number(BigInt(fill.filledBaseLots) > 0n);
        if (row.tradedWindows !== undefined && fill.leg === 'entry' && BigInt(fill.filledBaseLots) > 0n) row.tradedWindows++;
        row.positionLots = fill.positionBaseLots;
        row.cash += ((fill.side ?? (fill.leg==='entry'?'buy':'sell'))==='buy' ? -1n : 1n) * BigInt(fill.quoteLots);
        row.fees += BigInt(fill.feeQuoteLots);
        if (fill.leg === 'exit' && BigInt(fill.filledBaseLots) > 0n && fill.positionBaseLots === '0') {
          row.closed++;
          row.closedNet = row.cash - row.fees;
        }
      }
      for (const funding of delta.funding) byRef.get(funding.reference)!.funding += BigInt(funding.paymentQuoteLots);
      // A timer does not supply a quote. Mark on fresh book observations, account
      // changes and explicit feed gaps. Resume immediately after a missing mark.
      const quoteDue = event.kind === 'book' && (lastAt - lastEquityAt >= 2000 ||
        rows.some(row => row.equity.at(-1)?.netUsd === null) && mid !== null && missingFundingCount() === 0);
      if (quoteDue || delta.accounts.length || delta.funding.length || event.kind === 'book-gap') {
        const missing = missingFundingCount();
        for (const row of rows) {
          const sample = {at:lastAt, netUsd:markedNet(row,missing)};
          if (row.equity.at(-1)?.at === lastAt) row.equity.pop();
          archiveMark(row.equityHistory,sample);
          row.equity.push(sample);
          while (row.equity.length > 600 || row.equity[0].at < lastAt - 900_000) row.equity.shift();
        }
        lastEquityAt = lastAt;
      }
      if (lastAt >= sampleAt) {
        for (const row of rows) row.curve.push(Number(row.closedNet + row.funding) / 1e6);
        if (rows[0].curve.length >= 256) {
          for (const row of rows) row.curve = row.curve.filter((_, i) => i % 2 === 0);
          sampleInterval *= 2;
        }
        sampleAt = source.lockedAt + (Math.floor((lastAt - source.lockedAt) / sampleInterval) + 1) * sampleInterval;
      }
      return delta;
    },
    summary() {
      const missingFunding = missingFundingCount();
      return {
        lastAt,
        lastBookAt,
        bookAvailable: mid !== null,
        gaps,
        missingFunding,
        variants: rows.map((row) => {
          const position = Number(row.positionLots) / units;
          const { cash, fees, funding, closedNet, ...metrics } = row;
          return {
            ...metrics,
            curve: [...row.curve],
            position,
            positionValueUsd:position===0?0:mid!==null && lastBookAt!==null && lastAt-lastBookAt<=1000?position*mid:null,
            feesUsd: Number(fees) / 1e6,
            fundingUsd: Number(funding) / 1e6,
            closedNetUsd: Number(closedNet + funding) / 1e6,
            netUsd: markedNet(row,missingFunding),
          };
        }),
      };
    },
  };
}

type Reading = {name:string; netUsd:number|null; position:number; fills:number; closed:number; windows?:number; tradedWindows?:number};
const showcaseControls: Record<string,string> = {
  'v1-cg-dispersion-guard':'v0-phoenix-momentum', 'v1-cg-oi-confirmed-breakout':'v0-breakout-taker-flow',
  'v1-cg-funding-divergence':'v0-funding-carry', 'v2-spread-vol-circuit-breaker':'v0-phoenix-momentum',
  'v0-breakout-taker-flow':'v0-phoenix-momentum',
};
function experimentReading(source: Source, summary: {lastBookAt:number|null; missingFunding:number; variants:Reading[]}, v:Reading, index:number, cohort:string) {
  const cash = !!source.showcase && v.name === 'v2-conservative-no-trade-baseline';
  let parent = -1;
  if (source.showcase && !source.variants.length) parent = summary.variants.findIndex(row=>row.name===showcaseControls[v.name]);
  else if (source.btc && index>0) parent=0;
  else if (index>0) {
    const b = source.variants[index].draft;
    const baseline=source.variants.findIndex(v=>v.draft.direction===b.direction);
    const a=source.variants[baseline].draft;
    const keys = (draft: typeof a) => (draft.conditions ?? []).map(c=>JSON.stringify([c.metric,c.lookbackMs,c.operator,c.threshold]));
    const aKeys=keys(a), bKeys=keys(b);
    const differences=Number(a.kind!==b.kind)+Number(a.threshold!==b.threshold)+
      Math.max(aKeys.filter(c=>!bKeys.includes(c)).length,bKeys.filter(c=>!aKeys.includes(c)).length);
    if (differences===1 && baseline!==index) parent=baseline;
  }
  const benchmark = cash || (!!source.showcase && v.name==='v2-post-only-maker-slicer');
  const allocation = source.execution!.notionalUsd;
  return {role:benchmark ? 'Benchmark' as const : parent>=0 ? 'Variant' as const : (!source.showcase && index>0 && !(source.variants[index]?.draft.direction==='short' && source.variants.findIndex(v=>v.draft.direction==='short')===index) ? 'Independent' as const : 'Control' as const),
    controlId:parent>=0 ? hash(cohort+':'+parent).slice(0,24) : null, allocation, startedAt:source.lockedAt,
    markedAt:summary.lastBookAt, netUsd:summary.missingFunding || !v.fills ? null : v.netUsd,
    windows:v.windows,tradedWindows:v.tradedWindows,cash};
}

export function openContinuousPaper(directory: string, feed: MarketFeed, warn: (msg: string) => void,
  terminal?: import('./terminal-stream.ts').TerminalObserver) {
  const db = new DatabaseSync(join(directory, 'continuous.sqlite'));
  const artifacts = directionalArtifacts(db);
  const btc = btcArtifacts(db);
  const leader = new DatabaseSync(join(directory, 'continuous-worker.sqlite'));
  try {
    leader.exec('BEGIN IMMEDIATE');
  } catch {
    leader.close();
    db.close();
    throw new Error('Another continuous paper worker owns this data directory.');
  }
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS paper_ends(run TEXT PRIMARY KEY,seq INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS directional_artifacts(digest TEXT PRIMARY KEY,content TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, thesis TEXT NOT NULL, market TEXT NOT NULL, lock TEXT NOT NULL,
      digest TEXT NOT NULL, start_seq INTEGER NOT NULL, status TEXT NOT NULL, summary TEXT, error TEXT) STRICT;
    CREATE INDEX IF NOT EXISTS run_history ON runs(thesis);
    CREATE TABLE IF NOT EXISTS exit_policy_cutovers(run TEXT PRIMARY KEY REFERENCES runs(id), policy TEXT NOT NULL,
      after_seq INTEGER NOT NULL, recorded_at INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS packets(seq INTEGER PRIMARY KEY, market TEXT NOT NULL, at INTEGER NOT NULL, payload TEXT NOT NULL, funding_at INTEGER) STRICT;
    CREATE INDEX IF NOT EXISTS tape ON packets(market,seq);
    CREATE UNIQUE INDEX IF NOT EXISTS settlements ON packets(market,funding_at) WHERE funding_at IS NOT NULL;
    CREATE TABLE IF NOT EXISTS decisions(run TEXT NOT NULL, seq INTEGER NOT NULL, delta TEXT NOT NULL, PRIMARY KEY(run,seq)) STRICT;`);
  if (!db.prepare('PRAGMA table_info(runs)').all().some(column => column.name === 'experiment_key')) {
    db.exec(`BEGIN IMMEDIATE;
      ALTER TABLE runs ADD COLUMN experiment_key TEXT;
      DROP INDEX IF EXISTS active_run;
      CREATE UNIQUE INDEX active_run ON runs(thesis) WHERE status='running' AND experiment_key IS NULL;
      CREATE UNIQUE INDEX experiment_request ON runs(thesis,experiment_key);
      COMMIT;`);
  }
  db.exec('CREATE TABLE IF NOT EXISTS first_divergences(run TEXT NOT NULL, reference TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY(run,reference)) STRICT');
  db.exec('CREATE TABLE IF NOT EXISTS experiment_trade_packets(run TEXT NOT NULL,seq INTEGER NOT NULL,PRIMARY KEY(run,seq)) STRICT');
  const saveTradePacket = db.prepare('INSERT OR IGNORE INTO experiment_trade_packets VALUES(?,?)');
  const tradePackets = db.prepare('SELECT d.seq,d.delta FROM experiment_trade_packets t JOIN decisions d ON d.run=t.run AND d.seq=t.seq WHERE t.run=? ORDER BY t.seq');
  const tradeCache = new Map<string,{after:number;result:ReturnType<typeof dispersionAttribution>}>();
  function attributed(id:string, references:string[], after:number) {
    const cached = tradeCache.get(id);
    if (cached?.after === after) return cached.result;
    function* entries() {
      for (const row of tradePackets.iterate(id)) yield {sequence:Number(row.seq),changes:JSON.parse(String(row.delta || archive.read('decision',id,Number(row.seq))))};
    }
    const result = dispersionAttribution(references,entries(),after);
    if (tradeCache.size >= 128) tradeCache.delete(tradeCache.keys().next().value!);
    tradeCache.set(id,{after,result});
    return result;
  }
  const firstDifference = db.prepare('INSERT OR IGNORE INTO first_divergences VALUES(?,?,?)');
  const requestedRun = db.prepare('SELECT id FROM runs WHERE thesis=? AND experiment_key=?');
  db.exec(`CREATE TABLE IF NOT EXISTS paper_checkpoints(run TEXT PRIMARY KEY, sha256 TEXT NOT NULL, payload BLOB NOT NULL) STRICT`);
  const readCheckpoint = db.prepare('SELECT sha256,payload FROM paper_checkpoints WHERE run=?');
  const saveCheckpoint = db.prepare('INSERT OR REPLACE INTO paper_checkpoints VALUES(?,?,?)');
  const archive = openPaperArchive(db);
  const traces=packetTrace(db,archive,warn);
  type Cutover = { policy: typeof residualExitPolicy; afterSeq: number; recordedAt: number };
  const readPolicy = db.prepare('SELECT policy,after_seq AS afterSeq,recorded_at AS recordedAt FROM exit_policy_cutovers WHERE run=?');
  const recordPolicy = db.prepare('INSERT OR IGNORE INTO exit_policy_cutovers(run,policy,after_seq,recorded_at) VALUES(?,?,?,?)');
  const marketCursor = db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM packets WHERE market=?');
  type Run = { id: string; market: ArenaMarket; source: Source; digest: string; seq: number; nextCheckpoint: number; account: ReturnType<typeof openAccount>; equity:EquityBook; lastMark:number; needsHistory:boolean; pendingCutover?: Cutover };
  const runs = new Map<string, Run>();
  const feeds = new Map<string, { stop: AbortController; done: Promise<void> }>();
  let closing = false;
  let maintenance: ReturnType<typeof archivePaperSegments> | undefined;
  function compactHistory() {
    let next = hour;
    try {
      maintenance ??= archivePaperSegments(db, Date.now() - paperHotWindowMs);
      if (maintenance.next().done) maintenance = undefined;
      else next = 500;
    } catch (error) {
      maintenance = undefined;
      warn('Paper archive deferred: ' + String(error));
    } finally {
      if (!closing) maintenanceTimer = setTimeout(compactHistory, next).unref();
    }
  }
  const contexts = new Map<ArenaMarket, Extract<DirectionalShadowInput, {kind:'cross-venue-context'}>['context']>();
  let replaying = false;
  let maintenanceTimer = setTimeout(compactHistory, 60_000).unref();
  const marketRuns = (market: ArenaMarket) => [...runs.values()].filter((run) => run.market === market);
  const snapshot = db.prepare('UPDATE runs SET summary=? WHERE id=?');
  const saveDelta = db.prepare('INSERT OR IGNORE INTO decisions VALUES (?,?,?)');
  function apply(run: Run, seq: number, event: DirectionalShadowInput, at: number, verifyOnly=false) {
    if (run.pendingCutover && seq > run.pendingCutover.afterSeq) {
      const { policy, recordedAt } = run.pendingCutover;
      run.account.apply({ kind: 'exit-policy', policy }, recordedAt);
      run.pendingCutover = undefined;
    }
    if (event.kind === 'funding' && event.effectiveAt <= run.source.lockedAt) {
      run.seq = seq;
      return;
    }
    const delta = run.account.apply(event, at);
    if ((event.kind==='book' && at-run.lastMark>=2000) || event.kind==='book-gap' || delta.accounts.length || delta.funding.length ||
        (event.kind==='book' && Object.values(run.equity).some(r=>r.recent.at(-1)?.netUsd===null) && at!==run.lastMark)) {
      observeEquity(run.equity,run.account.summary().variants,run.source.startingCapitalUsd??run.source.execution!.notionalUsd,at,seq,delta);
      run.lastMark=at;
    }
    if (Object.values(delta).some((list) => list.length)) {
      if (!verifyOnly && (delta.intents.length || delta.accounts.length) && run.source.variants.some(v=>v.draft.lookbackMs)) {
        saveTradePacket.run(run.id,seq);
        tradeCache.delete(run.id);
      }
      const actions = delta.windows?.[0]?.actions;
      if (!verifyOnly && actions && run.source.variants.length === actions.length) {
        for (let i=1; i<actions.length; i++) {
          if (actions[i] !== actions[0]) firstDifference.run(run.id,labVariantRef(run.source.variants[i].draft),seq);
        }
      }
      const raw = JSON.stringify(delta);
      if (
        (verifyOnly || !saveDelta.run(run.id, seq, raw).changes) &&
        archive.decision(run.id, seq) !== raw
      )
        throw new Error('Replayed paper account disagrees with its archived decisions.');
    }
    if(!verifyOnly)traces.save(run.id,seq,delta,run.account.trace?.()??[]);
    run.seq = seq;
  }
  function checkpoint(run: Run) {
    // BTC indicator state is reconstructed from the retained market tape.
    if(run.source.btc){run.nextCheckpoint=Infinity;return;}
    const payload = deflateRawSync(serialize({ version: 2, needsHistory:run.needsHistory, equity:run.equity, lastMark:run.lastMark, digest: run.digest, seq: run.seq, state: run.account.checkpoint() }), { level: 1 });
    saveCheckpoint.run(run.id, createHash('sha256').update(payload).digest('hex'), payload);
    run.nextCheckpoint = Date.now() + 300_000;
  }
  function savedSummary(run:Run){
    return JSON.stringify({...run.account.summary(),performance:run.equity,needsHistory:run.needsHistory});
  }
  function fault(run: Run, error: unknown) {
    warn('Continuous paper run paused: ' + String(error));
    db.prepare("UPDATE runs SET status='failed', error=?,summary=? WHERE id=?").run(
      'Paper evidence could not be reconciled.',
      savedSummary(run),
      run.id,
    );
    runs.delete(run.id);
  }
  function publish(market: ArenaMarket, event: DirectionalShadowInput, at: number) {
    const active = marketRuns(market);
    if (!active.length || closing) return;
    if (event.kind === 'funding') {
      const prior = db
        .prepare('SELECT seq,payload FROM packets WHERE market=? AND funding_at=?')
        .get(market, event.effectiveAt);
      if (prior) {
        if (JSON.parse(String(prior.payload || archive.read('packet', market, Number(prior.seq)))).rateQuoteLotsPerBaseLot !== event.rateQuoteLotsPerBaseLot)
          for (const run of active) fault(run, 'Published funding changed');
        return;
      }
    }
    const result = db
      .prepare('INSERT INTO packets(market,at,payload,funding_at) VALUES (?,?,?,?)')
      .run(market, at, JSON.stringify(event), event.kind === 'funding' ? event.effectiveAt : null);
    if (event.kind === 'cross-venue-context') contexts.set(market,event.context);
    for (const run of active) {
      try {
        apply(run, Number(result.lastInsertRowid), event, at);
        if(run.source.btc && 'ingest' in run.account && (run.account.isComplete?.() ?? run.account.summary().completed)){
          const summary=savedSummary(run);
          db.exec('BEGIN IMMEDIATE');
          try{
            db.prepare('INSERT OR REPLACE INTO paper_ends VALUES(?,?)').run(run.id,run.seq);
            db.prepare("UPDATE runs SET status='completed',summary=? WHERE id=?").run(summary,run.id);
            db.exec('COMMIT');
          }catch(error){db.exec('ROLLBACK');throw error;}
          runs.delete(run.id);
          if(!marketRuns(market).length)feeds.get(market)?.stop.abort();
        }
      } catch (error) {
        fault(run, error);
      }
    }
    if (terminal && (event.kind==='book' || event.kind==='book-gap' || event.kind==='perp-flow')) {
      try {
        if(event.kind==='perp-flow')terminal.flow(market,event.frame);
        else terminal.observe(market,event.kind==='book'?event.book:null,at,Number(result.lastInsertRowid)); }
      catch (error) { warn('Terminal projection failed: '+String(error)); }
    }
    const due = active.find(run => runs.has(run.id) && run.nextCheckpoint <= Date.now());
    if (due) {
      try { checkpoint(due); } catch (error) {
        due.nextCheckpoint = Date.now() + 60_000;
        warn('Paper checkpoint deferred: ' + String(error));
      }
    }
  }
  function connect(run: Run) {
    const market = run.market;
    if (closing || feeds.has(market)) return;
    terminal?.worker(market,true);
    const stop = new AbortController();
    const done = (async () => {
      while (!closing && !stop.signal.aborted && marketRuns(market).length) {
        try {
          const prior = db.prepare('SELECT at FROM packets WHERE market=? ORDER BY seq DESC LIMIT 1').get(market);
          publish(market, { kind: 'book-gap' }, prior ? Number(prior.at) : Date.now());
          let nextHour = (Math.floor(Math.min(...marketRuns(market).map((r) => r.source.lockedAt)) / hour) + 1) * hour;
          const settlement = db.prepare('SELECT 1 FROM packets WHERE market=? AND funding_at=?');
          const nextFunding = () => {
            while (settlement.get(market, nextHour)) nextHour += hour;
            return nextHour;
          };
          await feed(
            market,
            run.source.execution!.marketRules!,
            stop.signal,
            (event, at) => publish(market, event, at),
            () =>
              marketRuns(market).some((r) =>
                !!r.source.showcase || r.source.variants.some((v) =>
                  v.draft.conditions?.some((c) => c.metric === 'cross_venue_basis_range_bps' || c.metric === 'cross_venue_price_dispersion_bps' || c.metric === 'relative_perp_premium_bps' || c.metric === 'phoenix_discount_to_venue_median_bps'),
                ),
              ),
            nextFunding,
            () => contexts.get(market)?.receivedAt ?? 0,
          );
        } catch (error) {
          if (!stop.signal.aborted) warn('Phoenix paper feed interrupted: ' + String(error));
        }
        if (!stop.signal.aborted && !closing) await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    })().finally(() => {
      feeds.delete(market);
      terminal?.worker(market,false);
      const active = marketRuns(market)[0];
      if (active && !closing) connect(active);
    });
    feeds.set(market, { stop, done });
  }
  function attach(lock: Lock, market: ArenaMarket, startSeq: number, digest: string) {
    const source = JSON.parse(lock.sourceJson) as Source;
    let seq = startSeq;
    let equity:EquityBook={},lastMark=0,needsHistory=false;
    let resumed: ReturnType<typeof openAccount> | undefined;
    const stored = readCheckpoint.get(source.id);
    if (stored) {
      try {
        const bytes = stored.payload as Uint8Array;
        if (createHash('sha256').update(bytes).digest('hex') !== stored.sha256) throw new Error('Checksum mismatch');
        const saved = deserialize(inflateRawSync(bytes));
        if (saved.version !== 1 && saved.version !== 2 || saved.digest !== digest || !Number.isSafeInteger(saved.seq) || saved.seq < startSeq ||
            saved.seq > startSeq && !db.prepare('SELECT 1 FROM packets WHERE market=? AND seq=?').get(market,saved.seq))
          throw new Error('Invalid checkpoint boundary');
        resumed = openAccount(lock, artifacts, btc, saved);
        seq=saved.seq;needsHistory=saved.version===1 || !!saved.needsHistory;
        if(saved.version===2) {
          equity=saved.equity;lastMark=saved.lastMark;
        }
      } catch (error) {
        warn('Rebuilding paper checkpoint from tape: ' + String(error));
      }
    }
    const cutover = readPolicy.get(source.id) as Cutover | undefined;
    const run: Run = { id: source.id, market, source, digest, seq, equity,lastMark,needsHistory, account: resumed ?? openAccount(lock, artifacts, btc),
      nextCheckpoint: Date.now() + 1000 + parseInt(digest.slice(0, 6), 16) % 300_000,
      pendingCutover: cutover && seq <= cutover.afterSeq ? cutover : undefined };
    for (const p of db
      .prepare('SELECT seq,at,payload FROM packets WHERE market=? AND seq>? ORDER BY seq')
      .iterate(market, seq))
      apply(run, Number(p.seq), JSON.parse(String(p.payload || archive.read('packet', market, Number(p.seq)))), Number(p.at));
    runs.set(run.id, run);
    return run;
  }
  let rebuilding:Promise<void>|undefined;
  async function rebuildMarks(){
    for(const live of [...runs.values()].filter(r=>r.needsHistory)){
      if(closing)return;
      try {
        const stored=db.prepare('SELECT lock,start_seq FROM runs WHERE id=?').get(live.id)!;
        const lock=JSON.parse(String(stored.lock)) as Lock;
        const replay:Run={...live,account:openAccount(lock,artifacts,btc),seq:Number(stored.start_seq),equity:{},lastMark:0,
          pendingCutover:readPolicy.get(live.id) as Cutover|undefined};
        const page=db.prepare('SELECT seq,at,payload FROM packets WHERE market=? AND seq>? AND seq<=? ORDER BY seq LIMIT 128');
        while(replay.seq<live.seq && runs.has(live.id) && !closing){
          const batch=page.all(live.market,replay.seq,live.seq);
          if(!batch.length)throw Error('Missing packet during equity rebuild');
          for(const p of batch)apply(replay,Number(p.seq),JSON.parse(String(p.payload||archive.read('packet',live.market,Number(p.seq)))),Number(p.at),true);
          await yieldToFeed();
        }
        if(!closing && runs.has(live.id) && replay.seq===live.seq){
          live.equity=replay.equity;live.lastMark=replay.lastMark;live.needsHistory=false;checkpoint(live);
        }
      }catch(error){warn('Historical Arena marks unavailable: '+String(error));}
    }
  }
  type Fill=Parameters<typeof positionHistory>[0][number];
  const fillCache=new Map<string,Fill[]>();
  const fillPacket=db.prepare('SELECT p.at,d.delta FROM decisions d JOIN packets p ON p.seq=d.seq WHERE d.run=? AND d.seq=?');
  function workspaceFills(run:string,sequence:number){
    const key=run+':'+sequence;
    const previous=fillCache.get(key);
    if(previous)return previous;
    const row=fillPacket.get(run,sequence);
    if(!row)return [];
    const delta=JSON.parse(String(row.delta||archive.read('decision',run,sequence)));
    const fills:Fill[]=delta.accounts.filter((f:Fill)=>BigInt(f.filledBaseLots)>0n)
      .map((f:Fill)=>({...f,at:f.at??Number(row.at),sequence}));
    if(fillCache.size>=1024)fillCache.delete(fillCache.keys().next().value!);
    fillCache.set(key,fills);
    return fills;
  }
  return {
    lastContext:(market:ArenaMarket)=>contexts.get(market),
    btcReplay:btc.replay,
    freezeBtc:btc.freeze,
    restore(retryRunIds = new Set((process.env.V0CAP_PAPER_EXIT_CUTOVER_RUNS ?? '').split(',').filter(Boolean))) {
      for (const row of db.prepare("SELECT * FROM runs WHERE status='running'").all()) {
        try {
          if (hash(String(row.lock)) !== row.digest) throw Error('Frozen rules changed');
          if (retryRunIds.has(String(row.id))) {
            recordPolicy.run(row.id, residualExitPolicy, marketCursor.get(row.market)!.seq, Date.now());
          }
          attach(JSON.parse(String(row.lock)), String(row.market) as ArenaMarket, Number(row.start_seq), String(row.digest));
        } catch (error) {
          warn(String(error));
          db.prepare("UPDATE runs SET status='failed',error=? WHERE id=?").run(
            'Saved paper run failed recovery.',
            row.id,
          );
        }
      }
      // Reuse already-recorded derivatives observations across recorder restarts.
      // Receipt timestamps remain unchanged for both the decision clock and billing cadence.
      for (const market of new Set([...runs.values()].map(run=>run.market))) {
        const since=Date.now()-900_000;
        for (const packet of db.prepare('SELECT seq,at,payload FROM packets WHERE market=? ORDER BY seq DESC').iterate(market)) {
          if (Number(packet.at)<since) break;
          const raw=String(packet.payload || archive.read('packet',market,Number(packet.seq)));
          if (!raw.includes('"cross-venue-context"')) continue;
          const event:DirectionalShadowInput=JSON.parse(raw);
          if(event.kind==='cross-venue-context' && event.market===market){contexts.set(market,event.context);break;}
        }
      }
      for (const run of runs.values()) connect(run);
      rebuilding=rebuildMarks();
    },
    start(thesis: string, execution: NonNullable<ThesisTrial['execution']>, variants: Source['variants'], showcase: boolean|typeof breakoutPairPreset = false, agent?:Source['agent'], experimentKey?: string, btcPlan?:BtcExperiment, forkRuntime?:string) {
      const existing = experimentKey ? requestedRun.get(thesis, experimentKey) : db.prepare("SELECT id FROM runs WHERE thesis=? AND status='running' AND experiment_key IS NULL").get(thesis);
      if (existing) return String(existing.id);
      const id = randomUUID(),
        market = execution.market!;
      const lockedAt = Date.now();
      if (showcase && (market !== 'SOL-PERP' || variants.length || !Number.isFinite(execution.notionalUsd) || execution.notionalUsd <= 0))
        throw Error('Start this cohort in an empty SOL-PERP workspace with a positive paper allocation.');
      const pair = showcase === breakoutPairPreset;
      if (pair) variants = breakoutVariants();
      const minuteWindow = variants.some(v => v.draft.lookbackMs === 900_000);
      const relative = variants.some(v => v.draft.conditions?.some(c => c.metric === 'relative_perp_premium_bps'));
      const initialContext = relative ? contexts.get(market) : undefined;
      const source: Source = { id, lockedAt, startingCapitalUsd:execution.notionalUsd, variants, ...(initialContext && initialContext.receivedAt <= lockedAt && {initialContext}),
        execution: minuteWindow ? minuteExecution(execution) : execution,
        ...(btcPlan && {btc:btcPlan}),
        ...(agent && { agent }),
        ...(pair && { showcase: breakoutPairPreset, hypothesisTitle: 'Does cross-venue price dispersion improve SOL breakout entries?' }),
      };
      let lock: Lock;
      if(btcPlan){
        const frozen=btc.freeze(btcPlan);
        lock={protocol:'btc-paper-v1',startedAt:lockedAt,sourceJson:JSON.stringify({...source,btc:frozen.plan}),digests:frozen.digests};
      }else if (showcase === true) {
        if (execution.notionalUsd !== 200_000 || !Number.isFinite((execution.marketRules as Rules & {makerFee?:number})?.makerFee))
          throw Error('The SOL showcase needs a $200,000 paper allocation and verified Phoenix fees.');
        lock = { protocol: solCohortVersion, startedAt: lockedAt, names: solCohortNames,
          sourceJson: JSON.stringify({ ...source, showcase: solCohortVersion }) };
      } else lock = continuousLock(source);
      let raw: string;
      const seq = Number(marketCursor.get(market)!.seq);
      db.exec('BEGIN IMMEDIATE');
      try {
        if ((minuteWindow || relative || forkRuntime) && lock.protocol !== solCohortVersion) {
          const frozen = artifacts.freeze(source,forkRuntime);
          lock = { ...artifacts.load(source, frozen).continuousLock(source), artifacts:frozen };
        }
        raw = JSON.stringify(lock);
        db.prepare("INSERT INTO runs(id,thesis,market,lock,digest,start_seq,status,experiment_key) VALUES(?,?,?,?,?,?,'running',?)").run(id, thesis, market, raw, hash(raw), seq, experimentKey ?? null);
        if (!btcPlan && !showcase && !minuteWindow) recordPolicy.run(id, residualExitPolicy, seq, lock.startedAt);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      connect(attach(lock, market, seq, hash(raw)));
      return id;
    },
    async replay(thesis: string, id: string, selection: {strategyDigest?: string; drafts?: Source['variants']}) {
      const row = db.prepare('SELECT * FROM runs WHERE id=? AND thesis=?').get(id,thesis);
      if (!row) return;
      if (replaying) throw Error('Another paper replay is running. Retry after it completes.');
      const original: Lock = JSON.parse(String(row.lock));
      if (hash(String(row.lock)) !== row.digest) throw Error('Frozen run checksum mismatch.');
      const source = JSON.parse(original.sourceJson) as Source;
      const existing = original.protocol !== solCohortVersion && original.artifacts;
      if (original.protocol!=='btc-paper-v1' && !existing && source.showcase !== breakoutPairPreset) throw Error('Select a continuous breakout run.');
      const through = runs.get(id)?.seq ?? db.prepare('SELECT seq FROM paper_ends WHERE run=?').get(id)?.seq;
      if (typeof through !== 'number') throw Error('This historical run has no recorded ending cursor.');
      const {account,strategyDigests}=(() => {
        if(original.protocol==='btc-paper-v1'){
          if(selection.drafts || selection.strategyDigest && !original.digests.includes(selection.strategyDigest))throw Error('Select a frozen digest from this BTC run.');
          return {account:openAccount(original,artifacts,btc),strategyDigests:original.digests};
        }
        let variants = selection.drafts ?? (existing ? source.variants : breakoutVariants());
        const minute = !existing || source.variants.some(v => v.draft.lookbackMs === 900_000);
        if (!variants.length || variants.some(v => Boolean(v.draft.lookbackMs === 900_000) !== minute)) throw Error('Use the decision clock frozen for this run.');
        if (selection.strategyDigest) {
          const index = existing ? existing.strategyDigests.indexOf(selection.strategyDigest) : -1;
          if (index < 0 || selection.drafts) throw Error('Select a frozen strategy digest belonging to this run.');
          variants = [variants[index]];
        }
        const selected = {...source, variants, execution: minute ? minuteExecution(source.execution!) : source.execution!};
        const frozen = existing && !selection.drafts ? {...existing, strategyDigests:selection.strategyDigest ? [selection.strategyDigest] : existing.strategyDigests} : artifacts.freeze(selected);
        const runtime = artifacts.load(selected,frozen);
        return {strategyDigests:frozen.strategyDigests,account: directionalPaperAccount(runtime.continuousLock(selected), undefined, runtime.startDirectionalShadow)};
      })();
      const input = createHash('sha256'), output = createHash('sha256');
      const compareSavedLedger = original.protocol==='btc-paper-v1' || Boolean(existing && !selection.drafts && !selection.strategyDigest);
      const savedDecision = db.prepare('SELECT delta FROM decisions WHERE run=? AND seq=?');
      let cutover = readPolicy.get(id) as Cutover | undefined;
      let packets = 0, seq = Number(row.start_seq);
      const page = db.prepare('SELECT seq,at,payload FROM packets WHERE market=? AND seq>? AND seq<=? ORDER BY seq LIMIT 256');
      replaying = true;
      try {
        while (seq < through) {
          const batch = page.all(row.market,seq,through);
          if (!batch.length) throw Error('Phoenix tape ends before the requested cursor.');
          for (const packet of batch) {
            seq = Number(packet.seq);
            const raw = String(packet.payload || archive.read('packet', String(row.market),seq));
            input.update(JSON.stringify([seq,packet.at,raw])).update('\n');
            packets++;
            const event: DirectionalShadowInput = JSON.parse(raw);
            if (cutover && seq > cutover.afterSeq) {
              account.apply({kind:'exit-policy',policy:cutover.policy},cutover.recordedAt);
              cutover = undefined;
            }
            if (event.kind === 'funding' && event.effectiveAt <= source.lockedAt) continue;
            const changes = account.apply(event,Number(packet.at));
            const changed = Object.values(changes).some(rows=>rows.length);
            if (compareSavedLedger) {
              const saved = savedDecision.get(id,seq);
              const recorded = saved && String(saved.delta || archive.read('decision',id,seq));
              if (recorded !== (changed ? JSON.stringify(changes) : undefined)) throw Error('Frozen replay differs from the workspace ledger at packet '+seq);
            }
            if (changed) output.update(JSON.stringify([seq,changes])).update('\n');
          }
          await yieldToFeed();
        }
        const summary=account.summary();
        const one=original.protocol==='btc-paper-v1' && selection.strategyDigest;
        return {run:id, through, packets, verifiedAgainstLedger:compareSavedLedger, strategyDigests:one?[one]:strategyDigests, inputSha256:input.digest('hex'), ledgerSha256:output.digest('hex'), summary:one?{...summary,variants:summary.variants.filter(v=>v.reference===one)}:summary};
      } finally { replaying = false; }
    },
    stop(thesis: string, id: string) {
      const owned = db.prepare('SELECT status FROM runs WHERE thesis=? AND id=?').get(thesis, id);
      if (!owned) return false;
      const run = runs.get(id);
      if (run) {
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare('INSERT OR REPLACE INTO paper_ends VALUES(?,?)').run(id,run.seq);
          db.prepare("UPDATE runs SET summary=?,status='stopped' WHERE id=?").run(savedSummary(run),id);
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
        runs.delete(id);
        if (!marketRuns(run.market).length) feeds.get(run.market)?.stop.abort();
      }
      return true;
    },
    derivedRun(key:string){
      return db.prepare('SELECT id,thesis FROM runs WHERE experiment_key=?').get(key);
    },
    runtimeCode(thesis:string,run:string){
      const row=db.prepare('SELECT lock,digest FROM runs WHERE thesis=? AND id=?').get(thesis,run);
      if(!row || hash(String(row.lock))!==row.digest)return;
      const lock:Lock=JSON.parse(String(row.lock));
      const source:Source=JSON.parse(lock.sourceJson);
      const digest=lock.protocol==='btc-paper-v1'?source.btc?.runtimeSha256:'artifacts' in lock?lock.artifacts?.runtimeSha256:undefined;
      if(!digest)return;
      const code=db.prepare(lock.protocol==='btc-paper-v1'?'SELECT body AS code FROM btc_runtimes WHERE digest=?':
        'SELECT content AS code FROM directional_artifacts WHERE digest=?').get(digest)?.code;
      return typeof code==='string' && hash(code)===digest ? {code,digest}:undefined;
    },
    workspace(thesis:string,runId:string|undefined,selection:number) {
      const row=runId===undefined?db.prepare('SELECT * FROM runs WHERE thesis=? ORDER BY rowid DESC LIMIT 1').get(thesis):
        db.prepare('SELECT * FROM runs WHERE thesis=? AND id=?').get(thesis,runId);
      if(!row)return null;
      if(hash(String(row.lock))!==row.digest)throw Error('Frozen rules changed');
      const lock:Lock=JSON.parse(String(row.lock)),source:Source=JSON.parse(lock.sourceJson);
      const id=String(row.id),live=runs.get(id);
      const saved=!live && row.summary?JSON.parse(String(row.summary)):undefined;
      const summary=live?.account.summary()??saved;
      const equity:EquityBook=live?.equity??saved?.performance??{};
      const partial=live?.needsHistory??saved?.needsHistory;
      const capital=source.startingCapitalUsd??source.execution!.notionalUsd;
      const cohort=hash('paper-arena:'+String(row.digest)).slice(0,24);
      const runtimeSha256=source.btc?.runtimeSha256??('artifacts' in lock?lock.artifacts?.runtimeSha256:undefined);
      const digests=lock.protocol==='btc-paper-v1'?lock.digests:'artifacts' in lock?lock.artifacts?.strategyDigests:undefined;
      const variants=summary?.variants.map((v:Reading & {reference:string;feesUsd:number;fundingUsd:number;closedNetUsd:number;
        lastDecision:string;shortfallUsd?:number|null;positionValueUsd?:number|null},i:number)=>{
        const record=equity[v.reference];
        const stale=row.status==='running' && Date.now()-(summary.lastBookAt??0)>15000;
        const marked=row.status!=='failed' && !summary.missingFunding && (!v.position || (summary.bookAvailable && !stale));
        const net=marked?v.netUsd:null;
        // Only draw a full settlement curve when every fill is indexed and
        // the account reconciles. Entry fills do not realize a P&L change.
        const settlements:{at:number;netUsd:number}[]=[];
        if(!partial && record && record.events.length<256 && !summary.missingFunding &&
            record.events.filter(e=>e.kind!=='Funding').length===v.fills && !source.btc && source.variants.length){
          let realized=0,closed=0;
          for(const event of record.events){
            if(event.kind==='Funding')realized+=event.paymentUsd??0;
            else if(event.kind==='Exit fill'){
              const flat=workspaceFills(id,event.sequence).some(f=>f.reference===v.reference && f.positionBaseLots==='0');
              if(!flat)continue;
              if(event.netUsd===null){closed=-1;break;}
              realized=event.netUsd;
              closed++;
            }else continue;
            settlements.push({at:event.at,netUsd:realized});
          }
          if(closed!==v.closed||Math.abs(realized-v.closedNetUsd)>1e-6)settlements.length=0;
          else settlements.unshift({at:source.lockedAt,netUsd:0});
        }
        return {settlements,id:hash(cohort+':'+i).slice(0,24),reference:v.reference,name:source.showcase===breakoutPairPreset?pairTitles[i]:v.name,
          controlId:summary.variants.length>1?experimentReading(source,summary,v,i,cohort).controlId:null,
          digest:digests?.[i],draft:source.variants[i]?.draft,netUsd:net,position:v.position,closed:v.closed,fills:v.fills,
          mark:v.position && marked && v.positionValueUsd!=null?v.positionValueUsd/v.position:null,
          closedNetUsd:summary.missingFunding?null:v.closedNetUsd,feesUsd:v.feesUsd,fundingUsd:v.fundingUsd,
          shortfallUsd:v.shortfallUsd,lastDecision:v.lastDecision,drawdownPct:partial?null:record?.drawdownPct,
          sharpe:record?hourlySharpe(record,v.closed):null};
      })??[];
      const selected=variants[selection];
      const record=selected ? equity[String(selected.reference)] : undefined;
      const events=record?.events??[];
      // The performance index contains fill packet IDs. Avoid walking every market
      // decision to reconstruct a handful of positions on every workspace refresh.
      const sequences=[...new Set(events.filter(e=>e.kind!=='Funding').map(e=>e.sequence))].slice(-64);
      const fills=sequences.flatMap(sequence=>workspaceFills(id,sequence).filter(f=>f.reference===selected.reference));
      const positions=positionHistory(fills,source.execution!.marketRules!.baseLotsDecimals,selected?.position??0);
      const history=(record?.minutes??[]).filter(p=>p.at<(record?.recent[0]?.at??Infinity)).concat(record?.recent??[]);
      return {id,market:row.market,status:row.status,error:row.error,capital,startedAt:source.lockedAt,at:summary?.lastAt,
        missingFunding:summary?.missingFunding,variants,history,events,positions,runtimeSha256,btc:source.btc,
        execution:source.execution,graph:'signalGraph' in lock?lock.signalGraph:undefined,
        firstDifference:selected?db.prepare('SELECT seq FROM first_divergences WHERE run=? AND reference=?').get(id,selected.reference)?.seq:undefined};
    },
    runDirectory(thesis:string) {
      return db.prepare(`SELECT id,market,status,lock,json_extract(lock,'$.startedAt') AS startedAt,
        experiment_key IS NOT NULL AS experiment FROM runs WHERE thesis=? ORDER BY rowid DESC`).all(thesis)
        .map(r=>({id:String(r.id),market:String(r.market),status:String(r.status),startedAt:Number(r.startedAt),experiment:!!r.experiment,names:strategyNames(JSON.parse(String(r.lock)))}));
    },
    inspectRun(thesis:string,id:string,sequence?:number,selection=0) {
      const r=db.prepare('SELECT market,lock,start_seq,status FROM runs WHERE thesis=? AND id=?').get(thesis,id);
      if (!r)return;
      const lock:Lock=JSON.parse(String(r.lock)),source:Source=JSON.parse(lock.sourceJson);
      const names=strategyNames(lock),ref=names[selection]?.reference;
      if(!ref)return;
      const base={market:r.market,graph:'signalGraph' in lock?lock.signalGraph:null,names,status:r.status,
        graphHash:'signalGraphSha256' in lock?lock.signalGraphSha256:undefined,decimals:source.execution?.marketRules?.baseLotsDecimals};
      const start=Number(r.start_seq),market=String(r.market);
      const last=db.prepare('SELECT max(seq) AS seq FROM decisions WHERE run=?').get(id)?.seq;
      const observed=db.prepare('SELECT max(seq) AS seq FROM packet_updates WHERE run=?').get(id)?.seq;
      const latest=Math.max(Number(last??start),Number(observed??start));
      const end=Number(runs.get(id)?.seq??db.prepare('SELECT seq FROM paper_ends WHERE run=?').get(id)?.seq??latest);
      const event=sequence??(latest>start?latest:end);
      const row=event<=start||event>end?undefined:db.prepare('SELECT p.seq,p.at,p.payload,d.delta FROM packets p LEFT JOIN decisions d ON d.seq=p.seq AND d.run=? WHERE p.market=? AND p.seq=?').get(id,market,event);
      if(!row)return sequence===undefined?{...base,packet:null}:undefined;
      const seq=Number(row.seq),at=Number(row.at);
      const input:DirectionalShadowInput=JSON.parse(String(row.payload || archive.read('packet',market,seq)));
      type Delta=ReturnType<ReturnType<typeof startDirectionalShadow>['takeContinuousChanges']>;
      const changes:Delta=row.delta==null?{decisions:[],accounts:[],intents:[],funding:[]}:JSON.parse(String(row.delta || archive.read('decision',id,seq)));
      const native=traces.load(id,seq);
      const events=updatesFor(changes,at,native);
      const lifecycle=traces.inspect(id,seq,ref,events);
      const values=changes.signalReadings?.[0]??native.find(n=>n.action==='signal readings')?.values;
      const accounts=changes.accounts.map(a=>({...a,at:a.at??at,sequence:seq}));
      const arrivalBooks=new Map<string,NonNullable<Extract<DirectionalShadowInput,{kind:'book'}>['book']>>();
      for (const f of accounts) {
        if (f.slot==null || f.bookAgeMs==null)continue;
        const received=f.at-f.bookAgeMs,key=received+':'+f.slot;
        if(arrivalBooks.has(key))continue;
        for(const p of db.prepare('SELECT seq,at,payload FROM packets WHERE market=? AND seq<=? ORDER BY seq DESC LIMIT 512').iterate(r.market,f.sequence)){
          if(Number(p.at)<received)break;
          if(Number(p.at)!==received)continue;
          const candidate:DirectionalShadowInput=JSON.parse(String(p.payload || archive.read('packet',String(r.market),Number(p.seq))));
          if(candidate.kind==='book' && candidate.book.slot===f.slot){arrivalBooks.set(key,candidate.book);break;}
        }
      }
      const previous=db.prepare('SELECT seq,delta FROM decisions WHERE run=? AND seq<? ORDER BY seq DESC LIMIT 1').get(id,seq);
      const prior:Delta|undefined=previous && changes.signalReadings?.length
        ? JSON.parse(String(previous.delta || archive.read('decision',id,Number(previous.seq)))):undefined;
      return {...base,packet:{sequence:seq,at,...lifecycle,
        kind:input.kind,updates:[...marketUpdates(input,at),...events.filter(n=>!n.reference||n.reference===ref)],
        previousPacket:db.prepare('SELECT max(seq) AS seq FROM packets WHERE market=? AND seq>? AND seq<?').get(market,start,seq)?.seq,
        nextPacket:db.prepare('SELECT min(seq) AS seq FROM packets WHERE market=? AND seq>? AND seq<=?').get(market,seq,end)?.seq,
        book:changes.windows?.[0]?.book ?? (input.kind==='book'?input.book:null),
        previous:Math.max(Number(previous?.seq??0),Number(db.prepare('SELECT max(seq) AS seq FROM packet_updates WHERE run=? AND seq<?').get(id,seq)?.seq??0))||undefined,
        previousValues:prior?.signalReadings?.[0],
        next:db.prepare('SELECT min(seq) AS seq FROM (SELECT min(seq) AS seq FROM decisions WHERE run=? AND seq>? UNION ALL SELECT min(seq) FROM packet_updates WHERE run=? AND seq>?)').get(id,seq,id,seq)?.seq,
        values,funding:changes.funding,decisions:changes.decisions,intents:changes.intents,accounts:accounts.map(f=>({...f,arrivalBook:arrivalBooks.get((f.at-(f.bookAgeMs??0))+':'+f.slot)}))}};
    },
    forkableStrategies(thesis:string, runId?:string) {
      const result = new Map<string,ArenaFork>();
      for (const row of db.prepare('SELECT market,digest,lock FROM runs WHERE thesis=? AND (? IS NULL OR id=?)').iterate(thesis,runId??null,runId??null)) {
        const lock:Lock = JSON.parse(String(row.lock));
        const source:Source = JSON.parse(lock.sourceJson);
        const cohort = hash('paper-arena:'+row.digest).slice(0,24);
        const id = (i:number) => hash(cohort+':'+i).slice(0,24);
        const market = String(row.market) as ArenaMarket;
        if (lock.protocol === 'btc-paper-v1' && source.btc?.runtimeSha256) {
          const plan = source.btc;
          plan.values.forEach((value,i) => result.set(id(i),{kind:'btc',market,
            label:btcSettings[plan.preset].name+' · '+value+' '+btcSettings[plan.preset].parameter,
            preset:plan.preset,value,runtimeSha256:plan.runtimeSha256!}));
        } else if (lock.protocol !== solCohortVersion && lock.protocol !== 'btc-paper-v1') {
          const {capBps,holdMs,latencyMs}=source.execution!;
          source.variants.forEach(({name,draft},i) => result.set(id(i),{kind:'rule',market,label:name,draft,
            execution:{capBps,holdMs,latencyMs},runtimeSha256:lock.artifacts?.runtimeSha256}));
        }
      }
      return result;
    },
    replayTemplates(thesis:string) {
      const templates = [];
      for (const row of db.prepare('SELECT id,digest,lock FROM runs WHERE thesis=? AND experiment_key IS NOT NULL').iterate(thesis)) {
        const source = runs.get(String(row.id))?.source ?? JSON.parse((JSON.parse(String(row.lock)) as Lock).sourceJson) as Source;
        const cohort = hash('paper-arena:' + String(row.digest)).slice(0,24);
        for (const [index, variant] of source.variants.entries()) {
          const gate = variant.draft.conditions?.[0];
          if (variant.draft.kind !== 'breakout' || variant.draft.lookbackMs !== 900000 || variant.draft.threshold !== 0 ||
            variant.draft.conditions?.length !== 1 || gate?.metric !== 'cross_venue_price_dispersion_bps' || gate.operator !== 'lte') continue;
          templates.push({id:hash(cohort + ':' + index).slice(0,24), run:String(row.id), reference:labVariantRef(variant.draft),
            label:variant.name, limitBps:gate.threshold, index});
        }
      }
      return templates;
    },
    publicResults(thesis: string, phase: 'active' | 'finished', publicLabels = false): ArenaSimulation[] {
      const result: ArenaSimulation[] = [];
      const filter = phase === 'active' ? "status='running'" : "status!='running'";
      for (const row of db
        .prepare("SELECT id,digest,market,status,summary,lock,experiment_key FROM runs WHERE thesis=? AND " + filter + " ORDER BY rowid DESC")
        .iterate(thesis)) {
        const summary =
          runs.get(String(row.id))?.account.summary() ??
          (row.summary ? (JSON.parse(String(row.summary)) as ReturnType<ReturnType<typeof directionalPaperAccount>['summary']>) : null);
        if (!summary) continue;
        const source = runs.get(String(row.id))?.source ?? JSON.parse((JSON.parse(String(row.lock)) as Lock).sourceJson) as Source;
        const cohort = hash('paper-arena:' + String(row.digest)).slice(0, 24);
        const performance=runs.get(String(row.id))?.equity ?? (summary as {performance?:EquityBook}).performance;
        const capital=source.startingCapitalUsd??source.execution!.notionalUsd;
        const partial=runs.get(String(row.id))?.needsHistory??(summary as {needsHistory?:boolean}).needsHistory;
        for (const [i, v] of summary.variants.entries()) {
          const record=performance?.[v.reference];
          const sample=record?.recent.at(-1);
          const stale=row.status==='running' && v.position!==0 && Date.now()-(summary.lastBookAt??0)>15000;
          const net=row.status==='failed'||summary.missingFunding||stale || (v.position!==0 && !summary.bookAvailable) ? null : sample ? sample.netUsd : v.netUsd;
          const scored = row.status !== 'failed' && !summary.missingFunding && v.closed > 0;
          result.push({
            id: hash(cohort + ':' + i).slice(0, 24),
            label: publicLabels && row.experiment_key ? (i ? 'Variation ' + i : 'Original') : source.showcase===breakoutPairPreset ? pairTitles[i] : v.name,
            agent:source.agent ?? source.variants[i]?.agent,
            ...(!publicLabels && source.showcase===breakoutPairPreset && {pair:{experiment_id:source.id,hypothesis_title:source.hypothesisTitle!}}),
            ...(summary.variants.length > 1 && {experiment:{...experimentReading(source,summary,v,i,cohort),markedAt:sample?.at??summary.lastBookAt,netUsd:v.fills?net:null}}),
            observedAt:summary.lastBookAt ?? undefined,
            paperSizeUsd:source.execution?.notionalUsd,startedAt:source.lockedAt,
            cohort,
            market: String(row.market),
            mode: 'Continuous',
            status:
              row.status === 'running'
                ? summary.bookAvailable && summary.lastBookAt && Date.now() - summary.lastBookAt <= 1000
                  ? 'Running'
                  : 'Awaiting book'
                : row.status === 'stopped'
                  ? 'Stopped'
                  : 'Interrupted',
            ...('equity' in v && Array.isArray(v.equity) && row.status!=='failed' && {equity:[...v.equity]}),
            ...('equityHistory' in v && Array.isArray(v.equityHistory) && row.status!=='failed' && {equityHistory:v.equityHistory}),
            ...(record && {equity:record.recent,equityHistory:record.minutes,events:record.events,
              ...(!partial && {tradeCashUsd:Number(record.tradeCashQuoteLots)/1e6}),
              drawdownPct:partial?null:record.drawdownPct,sharpe:hourlySharpe(record,v.closed)}),
            ...(sample && {positionValueUsd:record?.positionValueUsd}),
            startingCapitalUsd:capital,markedNetUsd:net,markAt:sample?.at??summary.lastAt,fundingUsd:v.fundingUsd,
            ...(row.status!=='running' && {endedAt:summary.lastAt}),
            fills:v.fills,feesUsd:v.feesUsd,position:v.position,
            curve: (scored || (v.fills>0 && publicLabels && row.status!=='failed' && summary.lastBookAt && !summary.missingFunding)) ? [...v.curve, v.closedNetUsd] : [],
            pnl: scored ? v.closedNetUsd : null,
            trades: v.closed,
            drawdown: null,
            funding: !summary.missingFunding,
            eligible: scored && row.status === 'stopped' && v.position === 0,
          });
        }
      }
      return result;
    },
    publicEvent(thesis:string,simulation:string,sequence:number,template?:{reference:string;limitBps:number},includeBook=false) {
      for(const run of db.prepare('SELECT id,digest,lock,market FROM runs WHERE thesis=?').iterate(thesis)) {
        const cohort=hash('paper-arena:'+run.digest).slice(0,24);
        const lock=JSON.parse(String(run.lock)) as Lock,source=JSON.parse(lock.sourceJson) as Source;
        const refs=lock.protocol==='btc-paper-v1'?lock.digests:source.variants.length?source.variants.map(v=>labVariantRef(v.draft)):lock.protocol===solCohortVersion?lock.names:[];
        const index=refs.findIndex((_,i)=>hash(cohort+':'+i).slice(0,24)===simulation);
        if(index<0)continue;
        const row=db.prepare('SELECT p.at,p.payload,d.delta FROM decisions d JOIN packets p ON p.seq=d.seq WHERE d.run=? AND d.seq=?').get(run.id,sequence);
        if(!row)return;
        const changes=JSON.parse(String(row.delta||archive.read('decision',String(run.id),sequence)));
        const ref=refs[index],at=Number(row.at);
        const events:import('@market-reps/arena-contract').ArenaFillMark[]=[];
        for(const f of changes.accounts??[])if(f.reference===ref && BigInt(f.filledBaseLots)>0n)
          events.push({sequence,at,kind:f.leg==='exit'?'Exit fill':'Entry fill',netUsd:null,feeUsd:Number(f.feeQuoteLots)/1e6,turnoverUsd:Number(f.quoteLots)/1e6});
        for(const f of changes.funding??[])if(f.reference===ref && BigInt(f.paymentQuoteLots)!==0n)
          events.push({sequence,at,kind:'Funding',netUsd:null,paymentUsd:Number(f.paymentQuoteLots)/1e6});
        const reading=template?.reference===ref && changes.decisions?.find((d:{reference:string})=>d.reference===ref);
        const window=changes.windows?.[0];
        if(!events.length && !reading)return;
        const input:DirectionalShadowInput|undefined=includeBook?JSON.parse(String(row.payload||archive.read('packet',String(run.market),sequence))):undefined;
        const book=includeBook?(window?.book??(input?.kind==='book'?input.book:undefined)):undefined;
        return {at,sequence,market:String(run.market),events,...(book && {book:{slot:book.slot,bids:book.bids.slice(0,8),asks:book.asks.slice(0,8)}}),...(reading && template && {decision:{action:String(reading.action),limitBps:template.limitBps,
          observedBps:reading.dispersionBps,slot:window?.slot,snapshotAgeMs:window?.snapshot_age_ms,fresh:window?.snapshot_usable}})};
      }
    },
    ledger(thesis: string, id: string, before: number) {
      if (!db.prepare('SELECT 1 FROM runs WHERE id=? AND thesis=?').get(id, thesis)) return;
      const rows = db
        .prepare(
          `SELECT d.seq,p.at,d.delta FROM decisions d JOIN packets p ON p.seq=d.seq
        WHERE d.run=? AND d.seq<? ORDER BY d.seq DESC LIMIT 21`,
        )
        .all(id, before);
      const entries = rows
        .slice(0, 20)
        .map((row) => ({ sequence: Number(row.seq), at: Number(row.at), changes: JSON.parse(String(row.delta || archive.read('decision', id, Number(row.seq)))) }));
      return { entries, next: rows.length > 20 ? entries[entries.length - 1].sequence : null };
    },
    activeStandard(thesis:string) {
      const row=db.prepare("SELECT id FROM runs WHERE thesis=? AND status='running' AND experiment_key IS NULL").get(thesis);
      return row && String(row.id);
    },
    experiments(thesis:string,before:number) {
      return db.prepare(`SELECT rowid AS cursor,id,status,json_extract(lock,'$.startedAt') AS startedAt
        FROM runs WHERE thesis=? AND experiment_key IS NOT NULL AND rowid<? ORDER BY rowid DESC LIMIT 21`).all(thesis,before);
    },
    requested(thesis: string, key: string) {
      const row = requestedRun.get(thesis,key);
      return row && String(row.id);
    },
    latest(thesis: string, runId?: string, after = 0) {
      const row = runId !== undefined ? db.prepare('SELECT * FROM runs WHERE thesis=? AND id=?').get(thesis,runId) : db.prepare('SELECT * FROM runs WHERE thesis=? ORDER BY rowid DESC LIMIT 1').get(thesis);
      if (!row) return null;
      const lock: Lock = JSON.parse(String(row.lock));
      const source = JSON.parse(lock.sourceJson) as Source;
      const summary =
        runs.get(String(row.id))?.account.summary() ?? (row.summary ? JSON.parse(String(row.summary)) : null);
      const cohort = hash('paper-arena:' + String(row.digest)).slice(0,24);
      if (summary) summary.variants = summary.variants.map((v: Reading,i:number) => ({
        ...v, ...(source.showcase===breakoutPairPreset && {name:pairTitles[i]}), id:hash(cohort + ':' + i).slice(0,24), ...(summary.variants.length>1 && {experiment:experimentReading(source,summary,v,i,cohort)}),
      }));
      return {
        id: row.id,
        market: row.market,
        status: row.status,
        error: row.error,
        lockedAt: source.lockedAt,
        notionalUsd: source.execution?.notionalUsd,
        ...(source.btc && lock.protocol==='btc-paper-v1' && {btc:source.btc,strategyDigests:lock.digests}),
        ...(row.experiment_key && !source.btc && source.variants.some(v=>v.draft.lookbackMs) && {attribution:attributed(String(row.id),source.variants.map(v=>labVariantRef(v.draft)),after)}),
        firstDifferences:db.prepare('SELECT reference,seq AS sequence FROM first_divergences WHERE run=?').all(row.id),
        commitment: row.digest,
        ...(lock.protocol !== solCohortVersion && lock.artifacts && {strategyDigests:lock.artifacts.strategyDigests, strategies:source.variants.map((v,i)=>({name:v.name, draft:v.draft, digest:lock.artifacts!.strategyDigests[i]}))}),
        ...(source.showcase===breakoutPairPreset && {experiment_id:source.id,hypothesis_title:source.hypothesisTitle}),
        exitPolicyCutover: readPolicy.get(row.id) ?? null,
        summary,
      };
    },
    async close() {
      closing = true;
      traces.close();
      clearTimeout(maintenanceTimer);
      await rebuilding;
      for (const { stop } of feeds.values()) stop.abort();
      await Promise.all([...feeds.values()].map((f) => f.done));
      try {
        for (const run of runs.values()) {
          snapshot.run(savedSummary(run), run.id);
          checkpoint(run);
        }
      } finally {
        db.close();
        leader.close();
      }
    },
  };
}
