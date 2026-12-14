import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { serialize, deserialize } from 'node:v8';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { archivePaperSegments, openPaperArchive, paperHotWindowMs } from './paper-archive.ts';
import { labVariantRef } from '@market-reps/arena-contract';
import type { ArenaMarket, ArenaSimulation, ThesisTrial } from '@market-reps/arena-contract';
import { continuousLock, residualExitPolicy, startDirectionalShadow } from './directional-shadow.ts';
import type { DirectionalShadowInput } from './directional-shadow.ts';

type Source = Parameters<typeof continuousLock>[0];
type Lock = ReturnType<typeof continuousLock>;
type Rules = NonNullable<NonNullable<Source['execution']>['marketRules']>;
export type MarketFeed = (
  market: ArenaMarket,
  rules: Rules,
  stop: AbortSignal,
  publish: (event: DirectionalShadowInput, at: number) => void,
  needsContext: () => boolean,
  nextFunding: () => number,
) => Promise<void>;
const hour = 3_600_000;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

function initialRows(source: Source) {
  return source.variants.map((v) => ({
    name: v.name,
    reference: labVariantRef(v.draft),
    ruleHash: v.ruleFingerprint,
    fills: 0,
    skips: 0,
    closed: 0,
    positionLots: '0',
    fees: 0n,
    cash: 0n,
    funding: 0n,
    closedNet: 0n,
    curve: [0],
    lastDecision: '',
  }));
}
type AccountCheckpoint = {
  engine: ReturnType<ReturnType<typeof startDirectionalShadow>['checkpoint']>;
  rows: ReturnType<typeof initialRows>; sampleAt: number; sampleInterval: number;
  lastBookAt: number | null; mid: number | null; gaps: number; lastAt: number; fundingHours: number[];
};
function account(lock: Lock, saved?: AccountCheckpoint) {
  const source = JSON.parse(lock.sourceJson) as Source;
  const engine = startDirectionalShadow(lock, undefined, saved?.engine);
  const units = 10 ** source.execution!.marketRules!.baseLotsDecimals;
  const rows = saved?.rows ?? initialRows(source);
  let sampleAt = saved?.sampleAt ?? source.lockedAt + 60000,
    sampleInterval = saved?.sampleInterval ?? 60000;
  const byRef = new Map(rows.map((row) => [row.reference, row]));
  let lastBookAt = saved?.lastBookAt ?? null,
    mid = saved?.mid ?? null,
    gaps = saved?.gaps ?? 0,
    lastAt = saved?.lastAt ?? source.lockedAt;
  const fundingHours = new Set<number>(saved?.fundingHours);
  return {
    checkpoint(): AccountCheckpoint {
      return { engine: engine.checkpoint(), rows, sampleAt, sampleInterval, lastBookAt, mid, gaps, lastAt, fundingHours: [...fundingHours] };
    },
    apply(event: DirectionalShadowInput, at: number) {
      const packet = engine.next(event, at);
      engine.ingest(packet);
      lastAt = packet.receivedAt;
      if (event.kind === 'book') {
        lastBookAt = lastAt;
        mid =
          event.book.bids.length && event.book.asks.length ? (event.book.bids[0][0] + event.book.asks[0][0]) / 2 : null;
      }
      if (event.kind === 'book-gap') {
        gaps++;
        mid = null;
      }
      if (event.kind === 'funding') fundingHours.add(event.effectiveAt);
      const delta = engine.takeContinuousChanges();
      for (const decision of delta.decisions) {
        const row = byRef.get(decision.reference)!;
        row.lastDecision = decision.action;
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
        row.positionLots = fill.positionBaseLots;
        row.cash += (fill.leg === 'entry' ? -1n : 1n) * BigInt(fill.quoteLots);
        row.fees += BigInt(fill.feeQuoteLots);
        if (fill.leg === 'exit' && BigInt(fill.filledBaseLots) > 0n && fill.positionBaseLots === '0') {
          row.closed++;
          row.closedNet = row.cash - row.fees;
        }
      }
      for (const funding of delta.funding) byRef.get(funding.reference)!.funding += BigInt(funding.paymentQuoteLots);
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
      const first = Math.floor(source.lockedAt / hour) * hour + hour;
      const expected = Math.max(0, Math.floor((lastAt - first) / hour) + 1);
      const missingFunding = expected - fundingHours.size;
      return {
        lastAt,
        lastBookAt,
        bookAvailable: mid !== null,
        gaps,
        missingFunding,
        variants: rows.map((row) => {
          const position = Number(row.positionLots) / units;
          const mark =
            position === 0
              ? 0
              : mid !== null && lastBookAt !== null && lastAt - lastBookAt <= 1000
                ? position * mid
                : null;
          const { cash, fees, funding, closedNet, ...metrics } = row;
          return {
            ...metrics,
            curve: [...row.curve],
            position,
            feesUsd: Number(fees) / 1e6,
            fundingUsd: Number(funding) / 1e6,
            closedNetUsd: Number(closedNet + funding) / 1e6,
            netUsd: mark === null || missingFunding !== 0 ? null : Number(cash - fees + funding) / 1e6 + mark,
          };
        }),
      };
    },
  };
}

export function openContinuousPaper(directory: string, feed: MarketFeed, warn: (msg: string) => void) {
  const db = new DatabaseSync(join(directory, 'continuous.sqlite'));
  const leader = new DatabaseSync(join(directory, 'continuous-worker.sqlite'));
  try {
    leader.exec('BEGIN IMMEDIATE');
  } catch {
    leader.close();
    db.close();
    throw new Error('Another continuous paper worker owns this data directory.');
  }
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, thesis TEXT NOT NULL, market TEXT NOT NULL, lock TEXT NOT NULL,
      digest TEXT NOT NULL, start_seq INTEGER NOT NULL, status TEXT NOT NULL, summary TEXT, error TEXT) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS active_run ON runs(thesis) WHERE status='running';
    CREATE INDEX IF NOT EXISTS run_history ON runs(thesis);
    CREATE TABLE IF NOT EXISTS exit_policy_cutovers(run TEXT PRIMARY KEY REFERENCES runs(id), policy TEXT NOT NULL,
      after_seq INTEGER NOT NULL, recorded_at INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS packets(seq INTEGER PRIMARY KEY, market TEXT NOT NULL, at INTEGER NOT NULL, payload TEXT NOT NULL, funding_at INTEGER) STRICT;
    CREATE INDEX IF NOT EXISTS tape ON packets(market,seq);
    CREATE UNIQUE INDEX IF NOT EXISTS settlements ON packets(market,funding_at) WHERE funding_at IS NOT NULL;
    CREATE TABLE IF NOT EXISTS decisions(run TEXT NOT NULL, seq INTEGER NOT NULL, delta TEXT NOT NULL, PRIMARY KEY(run,seq)) STRICT;`);
  db.exec(`CREATE TABLE IF NOT EXISTS paper_checkpoints(run TEXT PRIMARY KEY, sha256 TEXT NOT NULL, payload BLOB NOT NULL) STRICT`);
  const readCheckpoint = db.prepare('SELECT sha256,payload FROM paper_checkpoints WHERE run=?');
  const saveCheckpoint = db.prepare('INSERT OR REPLACE INTO paper_checkpoints VALUES(?,?,?)');
  const archive = openPaperArchive(db);
  type Cutover = { policy: typeof residualExitPolicy; afterSeq: number; recordedAt: number };
  const readPolicy = db.prepare('SELECT policy,after_seq AS afterSeq,recorded_at AS recordedAt FROM exit_policy_cutovers WHERE run=?');
  const recordPolicy = db.prepare('INSERT OR IGNORE INTO exit_policy_cutovers(run,policy,after_seq,recorded_at) VALUES(?,?,?,?)');
  const marketCursor = db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM packets WHERE market=?');
  type Run = { id: string; market: ArenaMarket; source: Source; digest: string; seq: number; nextCheckpoint: number; account: ReturnType<typeof account>; pendingCutover?: Cutover };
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
  let maintenanceTimer = setTimeout(compactHistory, 60_000).unref();
  const marketRuns = (market: ArenaMarket) => [...runs.values()].filter((run) => run.market === market);
  const snapshot = db.prepare('UPDATE runs SET summary=? WHERE id=?');
  const saveDelta = db.prepare('INSERT OR IGNORE INTO decisions VALUES (?,?,?)');
  function apply(run: Run, seq: number, event: DirectionalShadowInput, at: number) {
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
    if (Object.values(delta).some((list) => list.length)) {
      const raw = JSON.stringify(delta);
      if (
        !saveDelta.run(run.id, seq, raw).changes &&
        archive.decision(run.id, seq) !== raw
      )
        throw new Error('Replayed paper account disagrees with its archived decisions.');
    }
    run.seq = seq;
  }
  function checkpoint(run: Run) {
    const payload = deflateRawSync(serialize({ version: 1, digest: run.digest, seq: run.seq, state: run.account.checkpoint() }), { level: 1 });
    saveCheckpoint.run(run.id, createHash('sha256').update(payload).digest('hex'), payload);
    run.nextCheckpoint = Date.now() + 300_000;
  }
  function fault(run: Run, error: unknown) {
    warn('Continuous paper run paused: ' + String(error));
    db.prepare("UPDATE runs SET status='failed', error=?,summary=? WHERE id=?").run(
      'Paper evidence could not be reconciled.',
      JSON.stringify(run.account.summary()),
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
    for (const run of active) {
      try {
        apply(run, Number(result.lastInsertRowid), event, at);
      } catch (error) {
        fault(run, error);
      }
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
                r.source.variants.some((v) =>
                  v.draft.conditions?.some((c) => c.metric === 'cross_venue_basis_range_bps'),
                ),
              ),
            nextFunding,
          );
        } catch (error) {
          if (!stop.signal.aborted) warn('Phoenix paper feed interrupted: ' + String(error));
        }
        if (!stop.signal.aborted && !closing) await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    })().finally(() => {
      feeds.delete(market);
      const active = marketRuns(market)[0];
      if (active && !closing) connect(active);
    });
    feeds.set(market, { stop, done });
  }
  function attach(lock: Lock, market: ArenaMarket, startSeq: number, digest: string) {
    const source = JSON.parse(lock.sourceJson) as Source;
    let seq = startSeq;
    let resumed: ReturnType<typeof account> | undefined;
    const stored = readCheckpoint.get(source.id);
    if (stored) {
      try {
        const bytes = stored.payload as Uint8Array;
        if (createHash('sha256').update(bytes).digest('hex') !== stored.sha256) throw new Error('Checksum mismatch');
        const saved = deserialize(inflateRawSync(bytes));
        if (saved.version !== 1 || saved.digest !== digest || !Number.isSafeInteger(saved.seq) || saved.seq < startSeq ||
            saved.seq > startSeq && !db.prepare('SELECT 1 FROM packets WHERE market=? AND seq=?').get(market,saved.seq))
          throw new Error('Invalid checkpoint boundary');
        resumed = account(lock, saved.state);
        seq = saved.seq;
      } catch (error) {
        warn('Rebuilding paper checkpoint from tape: ' + String(error));
      }
    }
    const cutover = readPolicy.get(source.id) as Cutover | undefined;
    const run: Run = { id: source.id, market, source, digest, seq, account: resumed ?? account(lock),
      nextCheckpoint: Date.now() + 1000 + parseInt(digest.slice(0, 6), 16) % 300_000,
      pendingCutover: cutover && seq <= cutover.afterSeq ? cutover : undefined };
    for (const p of db
      .prepare('SELECT seq,at,payload FROM packets WHERE market=? AND seq>? ORDER BY seq')
      .iterate(market, seq))
      apply(run, Number(p.seq), JSON.parse(String(p.payload || archive.read('packet', market, Number(p.seq)))), Number(p.at));
    runs.set(run.id, run);
    return run;
  }
  return {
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
      for (const run of runs.values()) connect(run);
    },
    start(thesis: string, execution: NonNullable<ThesisTrial['execution']>, variants: Source['variants']) {
      const existing = db.prepare("SELECT id FROM runs WHERE thesis=? AND status='running'").get(thesis);
      if (existing) return String(existing.id);
      const id = randomUUID(),
        market = execution.market!;
      const lock = continuousLock({ id, lockedAt: Date.now(), execution, variants });
      const raw = JSON.stringify(lock);
      const seq = Number(marketCursor.get(market)!.seq);
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare("INSERT INTO runs VALUES(?,?,?,?,?,?,'running',NULL,NULL)").run(id, thesis, market, raw, hash(raw), seq);
        recordPolicy.run(id, residualExitPolicy, seq, lock.startedAt);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      connect(attach(lock, market, seq, hash(raw)));
      return id;
    },
    stop(thesis: string, id: string) {
      const owned = db.prepare('SELECT status FROM runs WHERE thesis=? AND id=?').get(thesis, id);
      if (!owned) return false;
      const run = runs.get(id);
      if (run) {
        db.prepare("UPDATE runs SET summary=?,status='stopped' WHERE id=?").run(
          JSON.stringify(run.account.summary()),
          id,
        );
        runs.delete(id);
        if (!marketRuns(run.market).length) feeds.get(run.market)?.stop.abort();
      }
      return true;
    },
    publicResults(thesis: string, phase: 'active' | 'finished'): ArenaSimulation[] {
      const result: ArenaSimulation[] = [];
      const filter = phase === 'active' ? "status='running'" : "status!='running'";
      for (const row of db
        .prepare("SELECT id,digest,market,status,summary,lock FROM runs WHERE thesis=? AND " + filter + " ORDER BY rowid DESC")
        .iterate(thesis)) {
        const summary =
          runs.get(String(row.id))?.account.summary() ??
          (row.summary ? (JSON.parse(String(row.summary)) as ReturnType<ReturnType<typeof account>['summary']>) : null);
        if (!summary) continue;
        const source = runs.get(String(row.id))?.source ?? JSON.parse((JSON.parse(String(row.lock)) as Lock).sourceJson) as Source;
        const cohort = hash('paper-arena:' + String(row.digest)).slice(0, 24);
        for (const [i, v] of summary.variants.entries()) {
          const scored = row.status !== 'failed' && !summary.missingFunding && v.closed > 0;
          result.push({
            id: hash(cohort + ':' + i).slice(0, 24),
            label: v.name,
            agent:source.variants[i]?.agent,
            observedAt:summary.lastBookAt ?? undefined,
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
            curve: scored ? [...v.curve, v.closedNetUsd] : [],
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
    latest(thesis: string) {
      const row = db.prepare('SELECT * FROM runs WHERE thesis=? ORDER BY rowid DESC LIMIT 1').get(thesis);
      if (!row) return null;
      const source = JSON.parse((JSON.parse(String(row.lock)) as Lock).sourceJson) as Source;
      const summary =
        runs.get(String(row.id))?.account.summary() ?? (row.summary ? JSON.parse(String(row.summary)) : null);
      return {
        id: row.id,
        market: row.market,
        status: row.status,
        error: row.error,
        lockedAt: source.lockedAt,
        commitment: row.digest,
        exitPolicyCutover: readPolicy.get(row.id) ?? null,
        summary,
      };
    },
    async close() {
      closing = true;
      clearTimeout(maintenanceTimer);
      for (const { stop } of feeds.values()) stop.abort();
      await Promise.all([...feeds.values()].map((f) => f.done));
      try {
        for (const run of runs.values()) {
          snapshot.run(JSON.stringify(run.account.summary()), run.id);
          checkpoint(run);
        }
      } finally {
        db.close();
        leader.close();
      }
    },
  };
}
