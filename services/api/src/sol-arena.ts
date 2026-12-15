import { createHash, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { address, getAddressEncoder } from '@solana/kit';
import { document, sha256 } from '@market-reps/execution';
import type { AgentCredit, ArenaSimulation, ThesisVariant } from '@market-reps/arena-contract';
import { pilotLimits } from '@market-reps/execution/phoenix';
import { freezeSolStrategy, loadSolStrategy } from './sol-artifact.ts';
import { replaySolSession, inspectSolSession } from './sol-session.ts';

export type PromotionTerms = {
  protocol: 'v0cap-sol-promotion-v1';
  id: string;
  run: string;
  thesis: string;
  digest: string;
  evidence: string;
  wallet: string;
  cluster: 'phoenix-litesvm' | 'solana-mainnet';
  issuedAt: number;
  entryDeadline: number;
  market: 'SOL-PERP';
  maxBaseLots: '1';
  maxEntryQuoteLots: string;
  capBps: number;
  holdMs: number;
  maxTransactions: number;
  maxNetworkFeeLamports: string;
  stop: 'one entry and reduce-only exit';
};
type Row = {
  id: string;
  thesis: string;
  digest: string;
  label: string;
  agent: string | null;
  status: string;
  evidence: string | null;
  pnl: number | null;
};
export async function verifyPromotionSignature(terms: PromotionTerms, signature: string) {
  const key = await crypto.subtle.importKey(
    'raw',
    new Uint8Array(getAddressEncoder().encode(address(terms.wallet))),
    'Ed25519',
    false,
    ['verify'],
  );
  if (!(await crypto.subtle.verify('Ed25519', key, Buffer.from(signature, 'base64'), Buffer.from(document(terms)))))
    throw new Error('Wallet approval differs from the selected run or risk limits.');
}

export function openSolArena(directory: string) {
  const db = new DatabaseSync(join(directory, 'sol-arena.sqlite'));
  const artifacts = join(directory, 'sol-artifacts');
  const folder = (id: string) => join(directory, 'sol-runs', id);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS sol_runs(id TEXT PRIMARY KEY, thesis TEXT NOT NULL, digest TEXT NOT NULL, label TEXT NOT NULL,
      agent TEXT, status TEXT NOT NULL, evidence TEXT, pnl REAL) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS sol_active ON sol_runs(thesis) WHERE status='running';
    CREATE TABLE IF NOT EXISTS promotions(id TEXT PRIMARY KEY, run TEXT NOT NULL, terms TEXT NOT NULL, signature TEXT) STRICT;`);
  function find(thesis: string, id: string) {
    return db.prepare('SELECT * FROM sol_runs WHERE thesis=? AND id=?').get(thesis, id) as Row | undefined;
  }
  async function evidence(row: Row, loaded?: Awaited<ReturnType<typeof loadSolStrategy>>) {
    const artifact = loaded ?? await loadSolStrategy(artifacts, row.digest);
    const hash = createHash('sha256');
    const replay = replaySolSession(join(folder(row.id), 'session.sqlite'), artifact, (item) => {
      hash.update(document(item));
    });
    if (
      replay.venue !== 'phoenix-paper' ||
      replay.session !== row.id ||
      replay.positionBaseLots !== '0' ||
      replay.pending ||
      replay.orders.length !== 2 ||
      replay.orders[0].leg !== 'entry' ||
      replay.orders[1].leg !== 'exit' ||
      !replay.entryAttempted ||
      replay.feeQuoteLots === '0'
    )
      throw new Error('Promotion requires a completed and reconciled one-lot paper round trip.');
    const digest = sha256(
      document({ artifact: row.digest, session: row.id, journal: hash.digest('hex'), state: replay }),
    );
    return { artifact, digest, pnl: Number(replay.cashQuoteLots) / 1e6 };
  }
  const list = (thesis: string) =>
    db.prepare('SELECT * FROM sol_runs WHERE thesis=? ORDER BY rowid DESC').all(thesis) as Row[];
  async function releaseBinding(thesis: string, variant: Pick<ThesisVariant, 'name' | 'draft'>, pinnedRun?: string) {
    const submission = sha256(document({ name: variant.name, rules_json: variant.draft }));
    const rows = pinnedRun ? [find(thesis, pinnedRun)] : list(thesis);
    for (const row of rows) {
      if (!row || row.status !== 'complete' || row.label !== variant.name) continue;
      const artifact = await loadSolStrategy(artifacts, row.digest);
      if (artifact.manifest.submissionSha256 !== submission) continue;
      const checked = await evidence(row, artifact);
      if (checked.digest !== row.evidence) throw new Error('Frozen paper evidence changed.');
      return { run: row.id, artifactDigest: artifact.digest, paperEvidence: checked.digest };
    }
  }
  return {
    artifacts,
    folder,
    list,
    async inspect(thesis:string,id:string,seq?:number){
      const row=find(thesis,id);
      if(!row)return;
      const artifact=await loadSolStrategy(artifacts,row.digest);
      return inspectSolSession(join(folder(id),'session.sqlite'),artifact,row,seq);
    },
    find,
    releaseBinding,
    async start(thesis: string, variant: ThesisVariant, checkReview: () => boolean) {
      if (db.prepare("SELECT 1 FROM sol_runs WHERE thesis=? AND status='running'").get(thesis))
        throw new Error('A SOL paper run is already active for this thesis.');
      await mkdir(artifacts, { recursive: true, mode: 0o700 });
      const digest = await freezeSolStrategy({ name: variant.name, rules_json: variant.draft }, artifacts);
      const artifact = await loadSolStrategy(artifacts, digest);
      const id = randomUUID();
      if (!checkReview()) throw new Error('The reviewed thesis or paper grant has changed.');
      db.prepare("INSERT INTO sol_runs VALUES(?,?,?,?,?,'running',NULL,NULL)").run(
        id,
        thesis,
        digest,
        variant.name,
        variant.agent ? JSON.stringify(variant.agent) : null,
      );
      try {
        await mkdir(folder(id), { recursive: true, mode: 0o700 });
      } catch (error) {
        db.prepare("UPDATE sol_runs SET status='stopped' WHERE id=?").run(id);
        throw error;
      }
      return { id, artifact };
    },
    async finish(thesis: string, id: string) {
      const row = find(thesis, id);
      if (!row || row.status !== 'running') throw new Error('Unknown active SOL run.');
      const result = await evidence(row);
      db.prepare("UPDATE sol_runs SET status='complete',evidence=?,pnl=? WHERE id=? AND status='running'").run(
        result.digest,
        result.pnl,
        id,
      );
    },
    stop(id: string) {
      db.prepare("UPDATE sol_runs SET status='stopped' WHERE id=? AND status='running'").run(id);
    },
    interrupt() {
      db.exec("UPDATE sol_runs SET status='interrupted' WHERE status='running'");
    },
    results(thesis: string, phase: 'active' | 'finished'): ArenaSimulation[] {
      return list(thesis)
        .filter((row) => (row.status === 'running') === (phase === 'active'))
        .map((row) => ({
          id: row.id,
          label: row.label,
          agent: row.agent ? (JSON.parse(row.agent) as AgentCredit) : undefined,
          market: 'SOL-PERP',
          mode: 'Forward',
          cohort: row.id,
          status: row.status === 'complete' ? 'Reconciled' : row.status,
          curve: row.pnl === null ? [] : [0, row.pnl],
          pnl: row.pnl,
          drawdown: null,
          trades: row.status === 'complete' ? 1 : 0,
          eligible: row.status === 'complete',
          funding: row.status === 'complete',
        }));
    },
    async select(thesis: string, id: string, digest: string, wallet: string, cluster: PromotionTerms['cluster']) {
      const row = find(thesis, id);
      if (!row || row.status !== 'complete' || row.digest !== digest)
        throw new Error('Select the completed run and its pinned digest.');
      address(wallet);
      if (!['phoenix-litesvm', 'solana-mainnet'].includes(cluster)) throw new Error('Unknown Phoenix cluster.');
      const checked = await evidence(row);
      if (checked.digest !== row.evidence) throw new Error('Paper evidence changed.');
      const program = checked.artifact.manifest.program;
      const issuedAt = Date.now();
      const terms: PromotionTerms = {
        protocol: 'v0cap-sol-promotion-v1',
        id: randomUUID(),
        run: id,
        thesis,
        digest,
        evidence: checked.digest,
        cluster,
        wallet,
        issuedAt,
        entryDeadline: issuedAt + 900_000,
        market: 'SOL-PERP',
        maxBaseLots: '1',
        maxEntryQuoteLots: program.maxEntryQuoteLots,
        capBps: program.capBps,
        holdMs: program.holdMs,
        maxTransactions: 4,
        maxNetworkFeeLamports: pilotLimits.maxNetworkFeeLamports,
        stop: 'one entry and reduce-only exit',
      };
      db.prepare('INSERT INTO promotions VALUES(?,?,?,NULL)').run(terms.id, id, document(terms));
      return terms;
    },
    async approve(thesis: string, id: string, signature: string) {
      const row = db
        .prepare(
          'SELECT p.terms,p.signature FROM promotions p JOIN sol_runs r ON p.run=r.id WHERE p.id=? AND r.thesis=?',
        )
        .get(id, thesis);
      if (!row) throw new Error('Unknown owner promotion.');
      const terms = JSON.parse(String(row.terms)) as PromotionTerms;
      if (Date.now() >= terms.entryDeadline) throw new Error('Promotion review expired.');
      await verifyPromotionSignature(terms, signature);
      db.prepare('UPDATE promotions SET signature=? WHERE id=? AND signature IS NULL').run(signature, id);
    },
    async approved(id: string, cluster: PromotionTerms['cluster']) {
      const row = db.prepare('SELECT * FROM promotions WHERE id=?').get(id);
      if (!row?.signature) throw new Error('Owner and wallet approval are required.');
      const terms = JSON.parse(String(row.terms)) as PromotionTerms;
      if (terms.id !== id || terms.cluster !== cluster) throw new Error('Wrong promotion or cluster.');
      await verifyPromotionSignature(terms, String(row.signature));
      const run = find(terms.thesis, terms.run);
      if (!run || run.status !== 'complete' || run.digest !== terms.digest)
        throw new Error('Frozen Arena run changed.');
      const checked = await evidence(run);
      if (checked.digest !== terms.evidence) throw new Error('Approved paper evidence changed.');
      return { artifact: checked.artifact, terms, folder: join(folder(run.id), terms.id) };
    },
    close() {
      db.close();
    },
  };
}
