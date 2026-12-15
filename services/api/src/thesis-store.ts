import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { closeSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { btcSettings, dispersionVariants, type BtcExperiment, type DispersionExperiment } from '@market-reps/arena-contract';
import type { ArenaFork, ArenaVisibility, AgentCredit, ArenaMarket, DevnetReleaseTerms, FundedRound, PaperRunLedger, SelectedSkip, Thesis, ThesisTrial } from '@market-reps/arena-contract';
import { matchesFundedRound } from './funded-round.ts';
import { matchesPaperRun, matchesRunFunding } from './paper-run-ledger.ts';
import type { DevnetWalletChallenge } from './devnet-wallet.ts';
type ForkSettings = Pick<Extract<ArenaFork,{kind:'rule'}>,'execution'|'runtimeSha256'>;
type Record = { forkSettings?:ForkSettings; connection?: AgentCredit; walletOwner?: string; owner: string; agent?: { paper?: boolean; hash: string; expiresAt: number; selection?: { id: string; origin: string } }; thesis: Thesis; reviewedRoundId?: string;
  devnetWallet?: string; walletChallenge?: DevnetWalletChallenge;
  devnetReleaseApproval?: { terms: DevnetReleaseTerms; approvedAt: number; signature: string } };
const digest = (secret: string) => createHash('sha256').update(secret).digest('hex');
const credential = () => randomBytes(32).toString('base64url');

export class ThesisWriteConflict extends Error {
  readonly statusCode = 409;
  constructor() { super('The thesis changed while saving. Refresh and try again.'); }
}

function writeImmutable(file: string, value: unknown) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = file + '.' + randomUUID();
  const content = JSON.stringify(value);
  writeFileSync(temporary, content, { flag: 'wx', mode: 0o600, flush: true });
  try { linkSync(temporary, file); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || readFileSync(file, 'utf8') !== content) throw error;
    return false;
  } finally { unlinkSync(temporary); }
}

function readArtifact<T>(file: string): T | undefined {
  try { return JSON.parse(readFileSync(file, 'utf8')) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

export function openTheses(directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, 'theses.sqlite');
  closeSync(openSync(path, 'a', 0o600));
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; ' +
    'CREATE TABLE IF NOT EXISTS theses (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, payload TEXT NOT NULL) STRICT;');
  db.exec('CREATE TABLE IF NOT EXISTS pairings(id TEXT PRIMARY KEY,hash TEXT NOT NULL,name TEXT NOT NULL,host TEXT NOT NULL,expires INTEGER NOT NULL,thesis TEXT); CREATE TABLE IF NOT EXISTS trader_aliases(owner TEXT PRIMARY KEY,label TEXT NOT NULL UNIQUE)');
  if (!db.prepare('PRAGMA table_info(pairings)').all().some(column => column.name === 'experiment')) {
    db.exec('ALTER TABLE pairings ADD COLUMN experiment TEXT');
  }
  db.exec('CREATE TABLE IF NOT EXISTS published_runs(thesis TEXT NOT NULL, run TEXT NOT NULL, owner TEXT NOT NULL, PRIMARY KEY(thesis,run)) STRICT');
  if(!db.prepare('PRAGMA table_info(published_runs)').all().some(c=>c.name==='receipts'))
    db.exec('ALTER TABLE published_runs ADD COLUMN receipts INTEGER NOT NULL DEFAULT 0');
  if (!db.prepare('PRAGMA table_info(published_runs)').all().some(c => c.name === 'score_only'))
    db.exec('ALTER TABLE published_runs ADD COLUMN score_only INTEGER NOT NULL DEFAULT 0');
  if (!db.prepare('PRAGMA table_info(published_runs)').all().some(c => c.name === 'fork_json'))
    db.exec('ALTER TABLE published_runs ADD COLUMN fork_json TEXT');
  db.exec('CREATE TABLE IF NOT EXISTS strategy_templates(thesis TEXT NOT NULL, variant TEXT NOT NULL, owner TEXT NOT NULL, run TEXT NOT NULL, reference TEXT NOT NULL, label TEXT NOT NULL, bps REAL NOT NULL, PRIMARY KEY(thesis,variant)) STRICT');
  const read = db.prepare('SELECT revision, payload FROM theses WHERE id = ?');
  const insert = db.prepare('INSERT INTO theses VALUES (?, 0, ?) ON CONFLICT(id) DO NOTHING');
  const write = db.prepare('UPDATE theses SET revision = revision + 1, payload = ? WHERE id = ? AND revision = ?');
  const revisions = new WeakMap<Record, number>();

  function save(record: Record, value = record) {
    const revision = revisions.get(record);
    if (revision === undefined || write.run(JSON.stringify(value), record.thesis.id, revision).changes !== 1) throw new ThesisWriteConflict();
    revisions.set(record, revision + 1);
  }

  function archive(thesis: Thesis, trial: ThesisTrial) {
    if (trial.status !== 'complete' || !trial.report) return;
    const folder = join(directory, 'completed', thesis.id);
    writeImmutable(join(folder, trial.id + '.json'), trial);
  }

  function completedTrials(thesis: Thesis) {
    const folder = join(directory, 'completed', thesis.id);
    let files: string[] = [];
    try { files = readdirSync(folder); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const trials = new Map<string, ThesisTrial>();
    for (const file of files) {
      if (!/^[a-f0-9-]{36}\.json$/.test(file)) continue;
      const trial = JSON.parse(readFileSync(join(folder, file), 'utf8')) as ThesisTrial;
      if (file === trial.id + '.json' && trial.status === 'complete') trials.set(trial.id, trial);
    }
    for (const trial of [thesis.previousTrial, thesis.trial]) {
      if (trial?.status === 'complete') trials.set(trial.id, trial);
    }
    return [...trials.values()];
  }

  function archiveReplay(id: string, replay: NonNullable<Thesis['replay']>) {
    if(!/^[a-f0-9]{64}$/.test(replay.report.commitment)) throw new Error('Invalid replay commitment.');
    writeImmutable(join(directory,'replays',id,replay.report.commitment+'.json'),replay);
  }
  function completedReplays(thesis:Thesis) {
    const folder=join(directory,'replays',thesis.id);
    let files:string[]=[];
    try{files=readdirSync(folder);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    const reports=new Map<string,NonNullable<Thesis['replay']>>();
    for(const name of files){
      if(!/^[a-f0-9]{64}\.json$/.test(name))continue;
      const replay=readArtifact<NonNullable<Thesis['replay']>>(join(folder,name));
      if(replay && replay.report.commitment+'.json'===name)reports.set(replay.report.commitment,replay);
    }
    if(thesis.replay)reports.set(thesis.replay.report.commitment,thesis.replay);
    return [...reports.values()];
  }
  const fundedPath = (thesisId: string, trialId: string) => join(directory, 'accounting', thesisId, trialId + '.json');
  function legacyFunding(thesisId: string, trial: ThesisTrial) {
    try {
      const { evidence, fundingRaw } = JSON.parse(readFileSync(fundedPath(thesisId, trial.id), 'utf8')) as { evidence: FundedRound; fundingRaw: string };
      if (!evidence || !Array.isArray(evidence.variants) || typeof fundingRaw !== 'string') return;
      return matchesFundedRound(trial, evidence) && digest(fundingRaw) === evidence.fundingSourceSha256 ? { evidence, fundingRaw } : undefined;
    } catch (error) {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
  }

  const paperPath = (thesisId: string, trialId: string) => join(directory, 'paper-ledgers', thesisId, trialId + '.json');
  const runFundingPath = (thesisId: string, trialId: string) => join(directory, 'paper-funding', thesisId, trialId + '.json');
  function paperRun(thesisId: string, trial: ThesisTrial) {
    const ledger = readArtifact<PaperRunLedger>(paperPath(thesisId, trial.id));
    if (!ledger) return;
    if (!matchesPaperRun(trial, ledger)) throw new Error('Stored paper ledger differs from its frozen round.');
    return ledger;
  }

  function runFunding(thesisId: string, trial: ThesisTrial, ledger = paperRun(thesisId, trial)) {
    if (!ledger) return;
    const result = readArtifact<{ evidence: FundedRound; fundingRaw: string }>(runFundingPath(thesisId, trial.id));
    if (!result) return;
    if (!matchesRunFunding(trial, ledger, result.evidence) || digest(result.fundingRaw) !== result.evidence.fundingSourceSha256) {
      throw new Error('Stored funding differs from its frozen paper ledger.');
    }
    return result.evidence;
  }

  const replayBaselinePath = (thesis: Thesis, trial: ThesisTrial) => join(directory, 'replay-baselines', thesis.id, trial.id + '.json');

  function replayBaseline(thesis: Thesis, trial: ThesisTrial): Thesis['replay'] {
    try {
      return JSON.parse(readFileSync(replayBaselinePath(thesis, trial), 'utf8')) as NonNullable<Thesis['replay']>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const replay = thesis.replay;
      if (replay && replay.report.lockedAt <= trial.lockedAt && replay.report.tapeId !== trial.report?.tapeId) return replay;
    }
  }

  function preserveReplayBaseline(thesis: Thesis, trial: ThesisTrial) {
    const baseline = replayBaseline(thesis, trial);
    if (!baseline) return;
    const file = replayBaselinePath(thesis, trial);
    mkdirSync(join(directory, 'replay-baselines', thesis.id), { recursive: true, mode: 0o700 });
    const temporary = file + '.' + randomUUID();
    writeFileSync(temporary, JSON.stringify(baseline), { flag: 'wx', mode: 0o600, flush: true });
    try { linkSync(temporary, file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    finally { unlinkSync(temporary); }
  }

  function get(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) return;
    let row = read.get(id);
    if (!row) {
      const legacy = readArtifact<Record>(join(directory, id + '.json'));
      if (!legacy) return;
      if (legacy.thesis.id !== id) throw new Error('Legacy thesis identity differs from its filename.');
      insert.run(id, JSON.stringify(legacy));
      row = read.get(id);
    }
    if (!row) throw new Error('Thesis was unavailable after import.');
    const record = JSON.parse(String(row.payload)) as Record;
    revisions.set(record, Number(row.revision));
    return record;
  }

  function update(record: Record, message: string) {
    const { thesis } = record;
    const version = thesis.version + 1;
    const updates = [...thesis.updates.slice(-49), { version, at: Date.now(), message }];
    save(record, { ...record, thesis: { ...thesis, version, updates } });
    Object.assign(thesis, { version, updates });
    return thesis;
  }

  return {
    ids: () => [...new Set([...db.prepare('SELECT id FROM theses').all().map(row => String(row.id)),
      ...readdirSync(directory).filter(file => /^[a-f0-9-]{36}\.json$/.test(file)).map(file => file.slice(0, -5))])],
    get,
    update,
    save,
    close: () => db.close(),
    change(id: string, change: (record: Record) => string | undefined) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const record = get(id);
        if (!record) return;
        const message = change(record);
        if (!message) return;
        try { return update(record, message); }
        catch (error) { if (!(error instanceof ThesisWriteConflict) || attempt === 4) throw error; }
      }
    },
    archive,
    archiveReplay,
    completedReplays,
    completedTrials,
    fundedRound: (thesisId: string, trial: ThesisTrial) => legacyFunding(thesisId, trial)?.evidence,
    legacyFunding,
    paperRun,
    runFunding,
    savePaperRun(thesisId: string, trial: ThesisTrial, ledger: PaperRunLedger) {
      if (!matchesPaperRun(trial, ledger)) throw new Error('Paper ledger differs from its frozen round.');
      return writeImmutable(paperPath(thesisId, trial.id), ledger);
    },
    saveRunFunding(thesisId: string, trial: ThesisTrial, ledger: PaperRunLedger, result: { evidence: FundedRound; fundingRaw: string }) {
      if (!matchesRunFunding(trial, ledger, result.evidence) || digest(result.fundingRaw) !== result.evidence.fundingSourceSha256) {
        throw new Error('Funding differs from its frozen paper ledger.');
      }
      return writeImmutable(runFundingPath(thesisId, trial.id), result);
    },
    replayBaseline,
    preserveReplayBaseline,
    selectedSkip(thesisId: string, id: string) {
      if (!/^[a-f0-9]{64}$/.test(id)) return;
      try {
        const { id: storedId, ...payload } = JSON.parse(readFileSync(join(directory, 'selected-skips', thesisId, id + '.json'), 'utf8')) as SelectedSkip;
        if (storedId === id && digest(JSON.stringify(payload)) === id) return { id, ...payload } satisfies SelectedSkip;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    },
    selectSkip(record: Record, payload: Omit<SelectedSkip, 'id'>, origin: string) {
      if (!record.agent || record.agent.expiresAt <= Date.now()) return;
      const id = digest(JSON.stringify(payload));
      const receipt: SelectedSkip = { id, ...payload };
      const folder = join(directory, 'selected-skips', record.thesis.id);
      writeImmutable(join(folder, id + '.json'), receipt);
      record.agent.selection = { id, origin };
      save(record);
      return receipt;
    },
    clearSelectedSkip(record: Record, id: string) {
      if (record.agent?.selection?.id !== id) return false;
      delete record.agent.selection;
      save(record);
      return true;
    },
    reviewRound(record: Record, roundId: string) {
      record.reviewedRoundId = roundId;
      save(record);
    },
    requestAgent(name: string, host: string, experiment?: DispersionExperiment|BtcExperiment) {
      const id=randomUUID(), token=credential(), expiresAt=Date.now()+600000;
      db.prepare('DELETE FROM pairings WHERE expires<=?').run(Date.now());
      if (Number(db.prepare('SELECT count(*) AS n FROM pairings WHERE thesis IS NULL').get()?.n) >= 2048) throw Object.assign(new Error('Too many pending connections.'), {statusCode:429});
      db.prepare('INSERT INTO pairings(id,hash,name,host,expires,experiment) VALUES(?,?,?,?,?,?)').run(id,digest(token),name,host,expiresAt,experiment ? JSON.stringify(experiment) : null);
      return {id,token,expiresAt};
    },
    pairing(id:string) {
      return db.prepare('SELECT name,host,expires,thesis,experiment FROM pairings WHERE id=? AND expires>?').get(id,Date.now());
    },
    connectionStatus(id:string, token:string) {
      return db.prepare('SELECT thesis FROM pairings WHERE id=? AND hash=? AND expires>?').get(id,digest(token),Date.now());
    },
    approvePairing(id:string, account:{owner:string;keys:string[]}, market:ArenaMarket, size:number, visibility:'public'|'private', existingId?:string) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const row=db.prepare('SELECT * FROM pairings WHERE id=? AND expires>? AND thesis IS NULL').get(id,Date.now());
        if (!row) throw new ThesisWriteConflict();
        const owner = account.keys.find(key => db.prepare('SELECT 1 FROM trader_aliases WHERE owner=?').get(key)) ?? account.owner;
        db.prepare('INSERT INTO trader_aliases VALUES(?,?) ON CONFLICT(owner) DO NOTHING').run(owner,'Trader '+randomBytes(5).toString('hex'));
        const trader=String(db.prepare('SELECT label FROM trader_aliases WHERE owner=?').get(owner)!.label);
        const credit={id,name:String(row.name),host:String(row.host),trader};
        const experiment: DispersionExperiment | BtcExperiment | null = row.experiment ? JSON.parse(String(row.experiment)) : null;
        const variants = experiment?.market==='SOL-PERP' ? dispersionVariants(experiment.limitsBps).map(v => ({...v, agent:credit})) : [];
        const existing=existingId ? get(existingId) : undefined;
        if(existingId!==undefined && (!existing || experiment || !account.keys.includes(existing.walletOwner??'') ||
          existing.thesis.market!==market || existing.thesis.notionalUsd!==size || (existing.agent?.expiresAt??0)>Date.now()))
          throw Object.assign(Error('Choose an owned workspace with matching paper settings and no active grant.'),{statusCode:409});
        const {thesis}=existing??this.create(experiment?.market==='BTC-PERP' ? btcSettings[experiment.preset].name : experiment ? 'SOL breakout · dispersion limits' : credit.name+' · '+market,size,variants,market,visibility,account.owner);
        const record=get(thesis.id)!;
        record.connection=credit;
        record.agent={hash:String(row.hash),expiresAt:Date.now()+7*86400000,paper:true};
        save(record);
        db.prepare('UPDATE pairings SET thesis=?,expires=? WHERE id=?').run(thesis.id,record.agent.expiresAt,id);
        db.exec('COMMIT');
        return thesis.id;
      } catch(error) { db.exec('ROLLBACK'); throw error; }
    },
    sharedTemplates: () => db.prepare(`SELECT s.thesis,s.variant AS id,s.run,s.reference,s.label,s.bps AS limitBps
      FROM strategy_templates s JOIN theses t ON t.id=s.thesis WHERE s.owner=json_extract(t.payload,'$.walletOwner')
      ORDER BY s.rowid DESC`).all() as {thesis:string;id:string;run:string;reference:string;label:string;limitBps:number}[],
    setTemplate(thesis:string, owner:string, template:{id:string;run:string;reference:string;label:string;limitBps:number}, shared:boolean) {
      if (shared) db.prepare('INSERT INTO strategy_templates VALUES(?,?,?,?,?,?,?) ON CONFLICT(thesis,variant) DO NOTHING')
        .run(thesis,template.id,owner,template.run,template.reference,template.label,template.limitBps);
      else db.prepare('DELETE FROM strategy_templates WHERE thesis=? AND variant=? AND owner=?').run(thesis,template.id,owner);
    },
    publications: () => db.prepare(`SELECT p.thesis,p.run,t.revision,p.receipts,p.score_only AS scoreOnly,p.fork_json AS forkJson FROM published_runs p JOIN theses t ON t.id=p.thesis
      WHERE p.owner=json_extract(t.payload,'$.walletOwner') ORDER BY p.thesis,p.run`).all() as {thesis:string;run:string;revision:number;receipts:number;scoreOnly:number;forkJson:string|null}[],
    setReceiptSharing(thesis:string,run:string,owner:string,share:boolean){
      return db.prepare('UPDATE published_runs SET receipts=? WHERE score_only=0 AND thesis=? AND run=? AND owner=?').run(Number(share),thesis,run,owner).changes===1;
    },
    setPublication(thesis:string, run:string, owner:string, published:boolean) {
      if (published) db.prepare('INSERT INTO published_runs(thesis,run,owner) VALUES(?,?,?) ON CONFLICT(thesis,run) DO UPDATE SET owner=excluded.owner').run(thesis,run,owner);
      else db.prepare('DELETE FROM published_runs WHERE thesis=? AND run=? AND owner=?').run(thesis,run,owner);
    },
    setArenaVisibility(thesis:string, run:string, owner:string, visibility:ArenaVisibility, fork?:ArenaFork, template?:{id:string;run:string;reference:string;label:string;limitBps:number}) {
      if (visibility === 'public' && !fork) throw Error('An editable strategy is required.');
      db.exec('BEGIN IMMEDIATE');
      try {
        this.setPublication(thesis,run,owner,visibility !== 'unlisted');
        if (visibility !== 'unlisted')
          db.prepare('UPDATE published_runs SET score_only=?, fork_json=?, receipts=0 WHERE thesis=? AND run=? AND owner=?')
            .run(Number(visibility === 'private'),visibility === 'public' ? JSON.stringify(fork) : null,thesis,run,owner);
        if (visibility === 'public' && template) this.setTemplate(thesis,owner,template,true);
        else db.prepare('DELETE FROM strategy_templates WHERE thesis=? AND variant=? AND owner=?').run(thesis,run,owner);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    walletTheses: (wallet: string) => db.prepare("SELECT id,json_extract(payload,'$.connection.name') AS agentName,json_extract(payload,'$.connection.host') AS host,json_extract(payload,'$.agent.expiresAt') AS grantExpires,json_extract(payload,'$.thesis.notionalUsd') AS notionalUsd,json_extract(payload,'$.thesis.title') AS title,json_extract(payload,'$.thesis.market') AS market FROM theses WHERE json_extract(payload,'$.walletOwner')=? ORDER BY rowid DESC").all(wallet),
    create(title: string, notionalUsd: number, variants: Thesis['variants'] = [], market: ArenaMarket = 'SOL-PERP', visibility: 'private' | 'public' = 'private', walletOwner?: string, forkSettings?:ForkSettings) {
      const id = randomUUID();
      const token = credential();
      const thesis = { id, title, market, visibility, notionalUsd, version: 1, variants,
        updates: [{ version: 1, at: Date.now(), message: 'Thesis saved.' }] };
      if (insert.run(id, JSON.stringify({ owner: digest(token), walletOwner, forkSettings, thesis })).changes !== 1) throw new ThesisWriteConflict();
      return { thesis, token };
    },
    authenticate(id: string, authorization: string | undefined) {
      const record = get(id);
      const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization ?? '')?.[1];
      if (!record || !token) return;
      const hash = Buffer.from(digest(token), 'hex');
      if (timingSafeEqual(hash, Buffer.from(record.owner, 'hex'))) return { role: 'owner' as const, record };
      if (record.agent && Date.now() < record.agent.expiresAt && timingSafeEqual(hash, Buffer.from(record.agent.hash, 'hex'))) {
        return { role: 'agent' as const, record };
      }
    },
    issueAgent(record: Record) {
      const token = credential();
      const expiresAt = Date.now() + 3_600_000;
      record.agent = { hash: digest(token), expiresAt };
      save(record);
      return { token, expiresAt };
    },
    revokeAgent(record: Record) {
      delete record.agent;
      save(record);
    },
  };
}
