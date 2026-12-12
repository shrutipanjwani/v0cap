import { closeSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createOrderJournal, document, openOrderJournal, sha256 } from '@market-reps/execution';
import type { EventPacket, OrderJournalEvent } from '@market-reps/execution';
import { startDirectionalShadow } from './directional-shadow.ts';
import type { DirectionalShadowInput, DirectionalShadowLock } from './directional-shadow.ts';

export const directionalLockFile = 'directional-lock.json';
export const directionalEventsFile = 'events.ndjson';
type Packet = EventPacket<DirectionalShadowInput>;

export function parseDirectionalPackets(input: string) {
  if (!input.endsWith('\n')) throw new Error('Directional input is missing its last complete packet.');
  return input.slice(0, -1).split('\n').map(line => {
    const packet = JSON.parse(line) as Packet;
    if (document(packet) !== line + '\n') throw new Error('Directional input packet is not canonical.');
    return packet;
  });
}

export function openDirectionalPaperRun(folder: string, lock: DirectionalShadowLock) {
  const path = join(folder, 'directional-run.sqlite');
  closeSync(openSync(path, 'a', 0o600));
  const db = new DatabaseSync(path);
  const journals = new Map<string, { durable: ReturnType<typeof openOrderJournal>; projection: ReturnType<typeof createOrderJournal> }>();
  function close() {
    for (const { durable } of journals.values()) durable.close();
    db.close();
  }
  try {
    db.exec(`PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS directional_lock (id INTEGER PRIMARY KEY CHECK (id = 1), sha256 TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS directional_events (seq INTEGER PRIMARY KEY, payload TEXT NOT NULL) STRICT;`);
    const lockSha256 = sha256(document(lock));
    db.prepare('INSERT OR IGNORE INTO directional_lock VALUES (1, ?)').run(lockSha256);
    if (db.prepare('SELECT sha256 FROM directional_lock WHERE id = 1').get()?.sha256 !== lockSha256) {
      throw new Error('The saved directional run belongs to a different lock.');
    }
    const run = startDirectionalShadow(lock, reference => {
      const projection = createOrderJournal();
      const durable = openOrderJournal(join(folder, 'order-journal.sqlite'), reference);
      journals.set(reference, { projection, durable });
      return { get position() { return projection.position; }, order: projection.order, snapshot: projection.snapshot,
        append(events: readonly OrderJournalEvent[]) {
          const batch = projection.prepare(events);
          durable.append(batch.events);
          batch.commit();
          return batch.events.length;
        } };
    });
    const packets: Packet[] = [];
    const lines: string[] = [];
    function apply(packet: Packet, line: string) {
      run.ingest(packet);
      packets.push(packet);
      lines.push(line);
    }
    for (const row of db.prepare('SELECT seq, payload FROM directional_events ORDER BY seq').all()) {
      const line = String(row.payload);
      const packet = JSON.parse(line) as Packet;
      if (packet.sequence !== row.seq || line !== document(packet)) throw new Error('Saved directional packet is inconsistent.');
      apply(packet, line);
    }
    function checkOrders() {
      for (const { durable, projection } of journals.values()) {
        if (document(durable.snapshot()) !== document(projection.snapshot())) throw new Error('Directional orders disagree with the saved input cursor.');
      }
    }
    checkOrders();
    const insert = db.prepare('INSERT INTO directional_events (seq, payload) VALUES (?, ?)');
    let failed = false;
    const append = (packet: Packet) => {
      if (failed || packets.at(-1)?.event.kind === 'end') throw new Error('The current directional writer cannot accept more events.');
      const expected = run.next(packet.event, packet.receivedAt);
      if (packet.sequence !== expected.sequence || packet.receivedAt !== expected.receivedAt) throw new Error('Directional continuation is out of order.');
      const line = document(packet);
      try {
        insert.run(packet.sequence, line);
        apply(packet, line);
      } catch (error) {
        failed = true;
        throw error;
      }
    };
    return { append, record: (event: DirectionalShadowInput, at: number) => append(run.next(event, at)),
      get last() { return packets.at(-1); }, get saved() { return packets.length; },
      packets: () => packets.slice(), inspect: run.inspect,
      finish() {
        if (failed || packets.at(-1)?.event.kind !== 'end') throw new Error('Directional run has no saved end event.');
        checkOrders();
        const input = lines.join('');
        return { [directionalEventsFile]: input, ...run.finish(sha256(input)) };
      }, close };
  } catch (error) {
    close();
    throw error;
  }
}
