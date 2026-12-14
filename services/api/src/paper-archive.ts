import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

type Kind = 'packet' | 'decision';
type Entry = [number, string];
const checksum = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const layout = {
  packet: { table: 'packets', scope: 'market', body: 'payload' },
  decision: { table: 'decisions', scope: 'run', body: 'delta' },
} as const;

function unpack(bytes: Uint8Array, digest: string): Entry[] {
  const raw = inflateRawSync(bytes);
  if (checksum(raw) !== digest) throw new Error('Paper archive failed integrity verification.');
  return JSON.parse(raw.toString('utf8'));
}

export function openPaperArchive(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS paper_archive_v1(kind TEXT NOT NULL, scope TEXT NOT NULL,
    first_seq INTEGER NOT NULL, last_seq INTEGER NOT NULL, digest TEXT NOT NULL, payload BLOB NOT NULL,
    PRIMARY KEY(kind,scope,first_seq)) STRICT`);
  const segment = db.prepare(`SELECT first_seq,last_seq,digest,payload FROM paper_archive_v1
    WHERE kind=? AND scope=? AND first_seq<=? ORDER BY first_seq DESC LIMIT 1`);
  const decision = db.prepare('SELECT delta FROM decisions WHERE run=? AND seq=?');
  const caches: Partial<Record<Kind, { scope: string; first: number; last: number; entries: Map<number,string> }>> = {};
  function read(kind: Kind, scope: string, seq: number) {
    let cache = caches[kind];
    if (!cache || cache.scope !== scope || seq < cache.first || seq > cache.last) {
      const row = segment.get(kind, scope, seq);
      if (!row || Number(row.last_seq) < seq) throw new Error('Missing paper archive segment.');
      cache = caches[kind] = { scope, first: Number(row.first_seq), last: Number(row.last_seq),
        entries: new Map(unpack(row.payload as Uint8Array, String(row.digest))) };
    }
    const payload = cache.entries.get(seq);
    if (!payload) throw new Error('Missing paper archive entry.');
    return payload;
  }
  return { read, decision(run: string, seq: number) { return decision.get(run,seq)?.delta || read('decision',run,seq); } };
}

export const paperHotWindowMs = 6 * 3_600_000;

export function* archivePaperSegments(db: DatabaseSync, before: number) {
  openPaperArchive(db);
  for (const kind of ['packet', 'decision'] as const) {
    const { table, scope, body } = layout[kind];
    const scopes = db.prepare(kind === 'packet' ? 'SELECT DISTINCT market AS id FROM runs' : 'SELECT id FROM runs').all();
    const candidates = db.prepare(`SELECT t.seq,t.${body} AS payload,${kind === 'decision' ? 'p.at' : 't.at'} AS at FROM ${table} t
      ${kind === 'decision' ? 'JOIN packets p ON p.seq=t.seq' : ''}
      WHERE t.${scope}=? AND t.seq>? ORDER BY t.seq LIMIT 128`);
    const clear = db.prepare(kind === 'decision'
      ? "DELETE FROM decisions WHERE run=? AND seq BETWEEN ? AND ? AND delta!=''"
      : "UPDATE packets SET payload='' WHERE market=? AND seq BETWEEN ? AND ? AND payload!=''");
    const indexDecision = db.prepare("INSERT INTO decisions(run,seq,delta) VALUES(?,?,'')");
    for (const {id} of scopes) {
      let cursor = Number(db.prepare('SELECT coalesce(max(last_seq),0) AS n FROM paper_archive_v1 WHERE kind=? AND scope=?').get(kind,id)!.n);
      for (;;) {
        const entries: Entry[] = [];
        let entryBytes = 0;
        for (const row of candidates.iterate(id,cursor)) {
          if (Number(row.at) >= before) break;
          if (!row.payload) throw new Error('Unexpected empty ledger row.');
          const payload = String(row.payload);
          entries.push([Number(row.seq), payload]);
          entryBytes += Buffer.byteLength(payload);
          if (entryBytes >= 256 * 1024) break;
        }
        if (!entries.length) break;
        const raw = Buffer.from(JSON.stringify(entries));
        const digest = checksum(raw);
        const bytes = deflateRawSync(raw);
        const first = entries[0][0], last = entries[entries.length - 1][0];
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare('INSERT INTO paper_archive_v1 VALUES(?,?,?,?,?,?)').run(kind,id,first,last,digest,bytes);
          const stored = db.prepare('SELECT payload FROM paper_archive_v1 WHERE kind=? AND scope=? AND first_seq=?').get(kind,id,first)!;
          unpack(stored.payload as Uint8Array,digest);
          if (clear.run(id,first,last).changes !== entries.length) throw new Error('Paper archive range changed.');
          if (kind === 'decision') for (const [seq] of entries) indexDecision.run(id,seq);
          db.exec('COMMIT');
        } catch (error) {
          if (db.isTransaction) db.exec('ROLLBACK');
          throw error;
        }
        cursor = last;
        yield { rows: entries.length, rawBytes: raw.length, compressedBytes: bytes.length };
      }
      yield undefined;
    }
  }
}

export function archivePaperHistory(db: DatabaseSync, before: number) {
  const totals = { segments: 0, rows: 0, rawBytes: 0, compressedBytes: 0 };
  for (const part of archivePaperSegments(db,before)) {
    if (!part) continue;
    totals.segments++;
    totals.rows += part.rows;
    totals.rawBytes += part.rawBytes;
    totals.compressedBytes += part.compressedBytes;
  }
  return totals;
}

export function expandPaperHistory(db: DatabaseSync) {
  openPaperArchive(db);
  const next = db.prepare('SELECT * FROM paper_archive_v1 ORDER BY kind,scope,first_seq LIMIT 1');
  let rows = 0;
  for (let row; (row = next.get());) {
    const { table, scope, body } = layout[row.kind as Kind];
    const restore = db.prepare(`UPDATE ${table} SET ${body}=? WHERE ${scope}=? AND seq=? AND ${body}=''`);
    const entries = unpack(row.payload as Uint8Array, String(row.digest));
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [seq, payload] of entries) {
        if (restore.run(payload,row.scope,seq).changes !== 1) throw new Error('Paper archive index disagrees with segment.');
      }
      db.prepare('DELETE FROM paper_archive_v1 WHERE kind=? AND scope=? AND first_seq=?').run(row.kind,row.scope,row.first_seq);
      db.exec('COMMIT');
      rows += entries.length;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }
  return { rows };
}
