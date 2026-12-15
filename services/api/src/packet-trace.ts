import type { DatabaseSync } from 'node:sqlite';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import type { PacketUpdate } from '@market-reps/arena-contract';
import type { DirectionalShadowInput } from './directional-shadow.ts';
import type { openPaperArchive } from './paper-archive.ts';

type RecordRow = { reference: string; orderId?: string | number; at?: number; [field: string]: unknown };
type Delta = { intents: RecordRow[]; accounts: RecordRow[]; decisions: RecordRow[]; funding: RecordRow[] };
export function marketUpdates(input: DirectionalShadowInput, at: number): PacketUpdate[] {
  if (input.kind === 'book')
    return [
      {
        action: 'book snapshot',
        at,
        slot: input.book.slot,
        bids: input.book.bids.length,
        asks: input.book.asks.length,
        bestBid: input.book.bids[0]?.[0],
        bestAsk: input.book.asks[0]?.[0],
        book: input.book,
      },
    ];
  if (input.kind === 'perp-flow' && input.frame.kind === 'fills' && input.frame.fills.length)
    return input.frame.fills.map((fill) => ({ ...fill, action: 'market trade', at }));
  return [{ ...input, action: input.kind === 'perp-flow' ? input.frame.kind : input.kind, at }];
}

// Journal observations are independent of the digest-checked execution ledger.
// Runtimes without hooks still expose their original account and intent records.
export function updatesFor(delta: Delta, at: number, native: PacketUpdate[]) {
  const event = (r: RecordRow, action: string): PacketUpdate => ({ ...r, at: r.at ?? at, action });
  const entries: PacketUpdate[] = [];
  const executions = native.filter(
    (n) => n.action === 'execution' || (n.action === 'slice result' && Number(n.filledLots) > 0),
  );
  const accounts = delta.accounts.map((r, i) => {
    const e = executions[i];
    return event(
      r.orderId == null && e?.reference === r.reference && r.at === e.at ? { ...r, orderId: e.orderId } : r,
      'account',
    );
  });
  const same = (a: PacketUpdate, b: RecordRow) =>
    a.reference === b.reference && String(a.orderId) === String(b.orderId);
  for (const r of delta.intents)
    if (!native.some((n) => n.action === 'intent' && same(n, r))) entries.push(event(r, 'intent'));
  for (const n of native) {
    const intent = n.action === 'intent' && delta.intents.find((r) => same(n, r));
    entries.push(intent ? { ...intent, ...n } : n);
    if (n.action === 'execution' || n.action === 'slice result' || n.action === 'settled') {
      const i = accounts.findIndex((a) => a.orderId === n.orderId && a.reference === n.reference);
      if (i >= 0) entries.push(...accounts.splice(i, 1));
    }
  }
  return [...entries, ...accounts, ...delta.funding.map((r) => event(r, 'funding payment'))];
}

export function packetTrace(
  db: DatabaseSync,
  archive: ReturnType<typeof openPaperArchive>,
  warn: (message: string) => void,
) {
  db.exec(`CREATE TABLE IF NOT EXISTS packet_updates(run TEXT,seq INTEGER,body BLOB NOT NULL,PRIMARY KEY(run,seq)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS packet_orders(run TEXT,reference TEXT,order_id TEXT,seq INTEGER,PRIMARY KEY(run,reference,order_id,seq)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS packet_order_time ON packet_orders(run,reference,seq);
    CREATE TABLE IF NOT EXISTS trace_index(version INTEGER PRIMARY KEY,cursor INTEGER NOT NULL);`);
  const save = db.prepare('INSERT OR IGNORE INTO packet_updates VALUES(?,?,?)');
  const link = db.prepare('INSERT OR IGNORE INTO packet_orders VALUES(?,?,?,?)');
  const native = db.prepare('SELECT body FROM packet_updates WHERE run=? AND seq=?');
  const record = db.prepare(
    'SELECT p.at,d.delta FROM packets p LEFT JOIN decisions d ON d.seq=p.seq AND d.run=? WHERE p.seq=?',
  );
  const related = db.prepare(
    'SELECT seq FROM packet_orders WHERE run=? AND reference=? AND order_id=? ORDER BY seq',
  );
  function load(run: string, seq: number): PacketUpdate[] {
    const bytes = native.get(run, seq)?.body as Uint8Array | undefined;
    return bytes ? JSON.parse(inflateRawSync(bytes).toString()) : [];
  }
  function index(run: string, seq: number, rows: (PacketUpdate | RecordRow)[]) {
    for (const r of rows)
      if (r.reference && r.orderId != null) link.run(run, r.reference, String(r.orderId), seq);
  }
  // Incremental migration avoids scanning the ledger on every inspector request.
  let cursor = Number(db.prepare('SELECT cursor FROM trace_index WHERE version=1').get()?.cursor ?? 0);
  const end = Number(db.prepare('SELECT max(rowid) AS id FROM decisions').get()?.id ?? 0);
  const page = db.prepare(
    'SELECT rowid,run,seq,delta FROM decisions WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT 100',
  );
  const mark = db.prepare('INSERT OR REPLACE INTO trace_index VALUES(1,?)');
  let timer: ReturnType<typeof setTimeout> | undefined;
  function backfill() {
    if (cursor >= end) return;
    db.exec('SAVEPOINT trace_page');
    try {
      const batch = page.all(cursor, end);
      for (const row of batch) {
        const run = String(row.run),
          seq = Number(row.seq);
        const d: Delta = JSON.parse(String(row.delta || archive.read('decision', run, seq)));
        index(run, seq, [...d.intents, ...d.accounts]);
        cursor = Number(row.rowid);
      }
      if (!batch.length) cursor = end;
      mark.run(cursor);
      db.exec('RELEASE trace_page');
      if (cursor < end) timer = setTimeout(backfill, 10).unref();
    } catch (error) {
      db.exec('ROLLBACK TO trace_page; RELEASE trace_page');
      warn('Paper trace index paused: ' + String(error));
    }
  }
  timer = setTimeout(backfill, 10).unref();
  return {
    close() {
      clearTimeout(timer);
    },
    save(run: string, seq: number, d: Delta, extra: PacketUpdate[]) {
      if (!extra.length && !d.intents.length && !d.accounts.length) return;
      db.exec('SAVEPOINT trace_packet');
      try {
        if (extra.length) save.run(run, seq, deflateRawSync(JSON.stringify(extra), { level: 1 }));
        index(run, seq, [...extra, ...d.intents, ...d.accounts]);
        db.exec('RELEASE trace_packet');
      } catch (error) {
        db.exec('ROLLBACK TO trace_packet; RELEASE trace_packet');
        throw error;
      }
    },
    load,
    inspect(run: string, seq: number, reference: string, events: PacketUpdate[]) {
      const ids = new Set(
        events.filter((e) => e.reference === reference && e.orderId != null).map((e) => String(e.orderId)),
      );
      const orders = Array.from(ids, (orderId) => {
        const sequences = new Set([...related.all(run, reference, orderId).map((r) => Number(r.seq)), seq]);
        const stages = [...sequences]
          .sort((a, b) => a - b)
          .flatMap((sequence) => {
            const row = record.get(run, sequence)!;
            const delta: Delta =
              row.delta == null
                ? { decisions: [], intents: [], accounts: [], funding: [] }
                : JSON.parse(String(row.delta || archive.read('decision', run, sequence)));
            return updatesFor(delta, Number(row.at), load(run, sequence))
              .filter((e) => e.reference === reference && String(e.orderId) === orderId)
              .map((e) => ({ ...e, sequence }));
          });
        return { orderId, stages };
      });
      return {
        orders,
        indexing: cursor < end,
        previousOrder: db
          .prepare('SELECT max(seq) AS seq FROM packet_orders WHERE run=? AND reference=? AND seq<?')
          .get(run, reference, seq)?.seq,
        nextOrder: db
          .prepare('SELECT min(seq) AS seq FROM packet_orders WHERE run=? AND reference=? AND seq>?')
          .get(run, reference, seq)?.seq,
      };
    },
  };
}
