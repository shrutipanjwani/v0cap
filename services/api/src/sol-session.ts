import { closeSync, openSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { document, type EventPacket } from '@market-reps/execution';
import type { SolInput, SolOrder } from '@market-reps/execution/phoenix/sol-program';
import type { loadSolStrategy } from './sol-artifact.ts';

export type FrozenSol = Awaited<ReturnType<typeof loadSolStrategy>>;
export type SolLedgerRow = { packet: EventPacket<SolInput>; order?: SolOrder; trace?:ReturnType<ReturnType<FrozenSol["start"]>["trace"]>; evidence?: string };

export function openSolSession(path: string, artifact: FrozenSol, session: string, startedAt: number, venue: string) {
  closeSync(openSync(path, 'a', 0o600));
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;' +
      'CREATE TABLE IF NOT EXISTS run(id INTEGER PRIMARY KEY CHECK(id=1), header TEXT NOT NULL) STRICT;' +
      'CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY, row TEXT NOT NULL) STRICT;');
    const header = document({ digest: artifact.digest, session, startedAt, venue });
    db.prepare('INSERT OR IGNORE INTO run VALUES(1,?)').run(header);
    if (db.prepare('SELECT header FROM run').get()?.header !== header) throw new Error('Session identity mismatch.');
    const engine = artifact.start(session, startedAt);
    const select = db.prepare('SELECT seq,row FROM events ORDER BY seq');
    for (const saved of select.iterate()) {
      const { packet, order } = JSON.parse(String(saved.row)) as SolLedgerRow;
      if (packet.sequence !== saved.seq || document(engine.ingest(packet) ?? null) !== document(order ?? null))
        throw new Error('Frozen strategy disagrees with the saved order journal.');
    }
    const insert = db.prepare('INSERT INTO events VALUES(?,?)');
    let failed = false;
    function record(event: SolInput, at: number, evidence?: string) {
      if (failed) throw new Error('Reopen the session from its committed cursor.');
      try {
        const packet = engine.next(event, at);
        if (packet.receivedAt !== at) throw new Error('Regressed SOL session time.');
        const order = engine.ingest(packet);
        const trace = venue==='phoenix-paper'?engine.trace?.():undefined;
        insert.run(packet.sequence, document({ packet, order, evidence, ...(trace&&(trace.values||trace.reason)&&{trace}) }));
        return order;
      } catch (error) { failed = true; throw error; }
    }
    function pendingOrder() {
      const pending = engine.state().pending;
      if (!pending) return;
      const saved = db.prepare("SELECT row FROM events WHERE json_extract(row,'$.order.clientOrderId')=? ORDER BY seq DESC LIMIT 1").get(pending);
      if (!saved) throw new Error('Missing durable pending order.');
      return (JSON.parse(String(saved.row)) as SolLedgerRow).order!;
    }
    const last = db.prepare('SELECT row FROM events ORDER BY seq DESC LIMIT 1');
    return { record, pendingOrder, lastTime: () => {
      const row = last.get();
      return row ? (JSON.parse(String(row.row)) as SolLedgerRow).packet.receivedAt : startedAt;
    }, state: engine.state, close: () => db.close(),
      rows: () => select.all().map(row => JSON.parse(String(row.row)) as SolLedgerRow) };
  } catch (error) { db.close(); throw error; }
}

export function replaySolSession(path: string, artifact: FrozenSol, observe?: (row: SolLedgerRow) => void) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const header = JSON.parse(String(db.prepare('SELECT header FROM run WHERE id=1').get()?.header));
    if (header.digest !== artifact.digest) throw new Error('Replay needs the approved artifact for this session.');
    const engine = artifact.start(header.session, header.startedAt);
    const orders: SolOrder[] = [];
    let events = 0;
    for (const saved of db.prepare('SELECT seq,row FROM events ORDER BY seq').iterate()) {
      const { packet, order } = JSON.parse(String(saved.row)) as SolLedgerRow;
      const decision = engine.ingest(packet);
      if (packet.sequence !== saved.seq || document(decision ?? null) !== document(order ?? null))
        throw new Error('Replay order diverged at event ' + saved.seq);
      observe?.(JSON.parse(String(saved.row)) as SolLedgerRow);
      if (decision) orders.push(decision);
      events++;
    }
    return { digest: artifact.digest, session: String(header.session), startedAt: Number(header.startedAt), venue: header.venue, events, orders, ...engine.state() };
  } finally { db.close(); }
}


// The paper journal is the authority for the release candidate's single-lot IOC.
export function inspectSolSession(path:string,artifact:FrozenSol,run:{id:string;label:string;status:string},sequence?:number){
  const db=new DatabaseSync(path,{readOnly:true});
  try{
    const header=JSON.parse(String(db.prepare('SELECT header FROM run WHERE id=1').get()?.header));
    if(header.digest!==artifact.digest||header.session!==run.id||header.venue!=='phoenix-paper')return;
    const {graph,market,baseLotsDecimals:decimals}=artifact.manifest.program;
    const reference=graph.outputs[0].reference;
    const base={market,decimals,status:run.status,graph,names:[{reference,name:run.label}]};
    const end=Number(db.prepare('SELECT max(seq) AS seq FROM events').get()?.seq);
    if(!end&&sequence===undefined)return {...base,packet:null};
    const seq=sequence??end;
    const found=db.prepare('SELECT row FROM events WHERE seq=?').get(seq);
    if(!found)return;
    const row:SolLedgerRow=JSON.parse(String(found.row));
    const {event,receivedAt:at}=row.packet;
    const orderId=row.order?.clientOrderId??(event.kind==='settlement'?event.clientOrderId:undefined);
    const stages:import('@market-reps/arena-contract').PacketUpdate[]=[];
    const intents=[],accounts=[];
    let previousOrder,nextOrder;
    for(const saved of db.prepare("SELECT seq,row FROM events WHERE json_extract(row,'$.order') IS NOT NULL OR json_extract(row,'$.packet.event.kind')='settlement' ORDER BY seq").iterate()){
      const sequence=Number(saved.seq);
      if(sequence<seq)previousOrder=sequence;
      if(sequence>seq)nextOrder??=sequence;
      const {packet,order}:SolLedgerRow=JSON.parse(String(saved.row));
      const e=packet.event,key={reference,orderId,at:packet.receivedAt,sequence};
      if(order&&order.clientOrderId===orderId){
        if(seq===sequence)intents.push({...order,...key,terms:order});
        stages.push({...key,...order,action:'intent'},{...key,action:'arrival',slot:order.slot});
      }
      if(e.kind==='settlement'&&e.clientOrderId===orderId){
        if(seq===sequence)accounts.push({...e,...key,leg:'IOC'});
        stages.push({...key,...e,action:'account'});
      }
    }
    return {...base,packet:{sequence:seq,at,kind:event.kind,values:row.trace?.values,previousOrder,nextOrder,
      previousPacket:seq>1?seq-1:undefined,nextPacket:seq<end?seq+1:undefined,
      book:event.kind==='book'?event.book:null,accounts,intents,
      decisions:row.order||row.trace?[{reference,action:row.trace?.reason??(row.order?.leg==='exit'?'Exit requested':'Entry requested')}]:[],
      updates:[event.kind==='book'?{action:'book snapshot',at,slot:event.book.slot}:{...event,action:event.kind,at},...stages.filter(s=>s.sequence===seq)],
      orders:orderId?[{orderId,stages}]:[]}};
  }finally{db.close();}
}
