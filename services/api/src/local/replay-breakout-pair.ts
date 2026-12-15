import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { directionalArtifacts } from '../directional-artifacts.ts';
import { unsignedSolIoc } from '../sol-ioc.ts';
import { clientOrderId } from '@market-reps/execution';
import { labVariantRef } from '@market-reps/arena-contract';
import { continuousLock, type DirectionalShadowInput } from '../directional-shadow.ts';
import { directionalPaperAccount } from '../continuous-paper.ts';
import { breakoutVariants } from '../frozen-variants.ts';
import { openPaperArchive } from '../paper-archive.ts';
import { solCohortAccount } from '../sol-cohort-paper.ts';
import { breakoutPair, breakoutPairPreset } from '../sol-cohort-signals.ts';

const [pairFile, tapeFile = pairFile, throughArg] = process.argv.slice(2);
if (!pairFile) throw Error('Supply a recorded pair database and optionally a longer Phoenix packet database.');
const throughSeq = throughArg === undefined ? Number.MAX_SAFE_INTEGER : Number(throughArg);
if (!Number.isSafeInteger(throughSeq) || throughSeq < 1) throw Error('Expected a positive packet cursor.');
const pair = new DatabaseSync(pairFile, {readOnly: true});
const tape = new DatabaseSync(tapeFile, {readOnly: true});
const store = new DatabaseSync(':memory:');
store.exec('CREATE TABLE directional_artifacts(digest TEXT PRIMARY KEY, content TEXT NOT NULL) STRICT');
try {
  tape.exec('BEGIN');
  const pairRow = pair.prepare("SELECT id,start_seq,lock FROM runs WHERE json_extract(lock,'$.protocol')='sol-cohort-v1' AND json_extract(json_extract(lock,'$.sourceJson'),'$.showcase')=?").all(breakoutPairPreset);
  assert.equal(pairRow.length, 1, 'Select a database containing exactly one frozen legacy pair');
  const original = JSON.parse(JSON.parse(String(pairRow[0].lock)).sourceJson);
  const startSeq = pairFile === tapeFile ? Number(pairRow[0].start_seq) : 0;
  const bounds = tape.prepare("SELECT min(at) AS first, min(seq) AS lo,max(seq) AS hi FROM packets WHERE market='SOL-PERP' AND seq>? AND seq<=?").get(startSeq,throughSeq)!;
  const start = pairFile === tapeFile ? original.lockedAt : Number(bounds.first);
  const legacy = solCohortAccount(start, original.execution.marketRules, undefined,
    {experimentId: original.id, names: breakoutPair, notional: original.execution.notionalUsd, pair: true});
  const variants = breakoutVariants();
  const lock = continuousLock({...original, lockedAt:start, variants, execution:{...original.execution,capBps:5,latencyMs:250,holdMs:900_000}});
  const artifacts = directionalArtifacts(store);
  const source = JSON.parse(lock.sourceJson);
  const frozen = artifacts.freeze(source);
  const runtime = artifacts.load(source,frozen);
  let current = directionalPaperAccount(lock,undefined,runtime.startDirectionalShadow);
  const revised = artifacts.freeze({...source,variants:breakoutVariants(15)});
  assert.equal(frozen.strategyDigests[0],revised.strategyDigests[0]);
  assert.notEqual(frozen.strategyDigests[1],revised.strategyDigests[1]);
  let recovered = false;
  let unsignedOrders = 0;
  const fills = new Map<string, {leg: string; filledBaseLots: string; quoteLots: string; feeQuoteLots: string}>();
  const adapter = runtime.startDirectionalShadow(lock,undefined,undefined,(reference,intent)=>{
    const name = byReference.get(reference)!;
    const fill = fills.get(name);
    if (!fill) return {filled:0n,turnover:0n,fee:0n};
    assert.equal(fill.leg,intent.leg);
    fills.delete(name);
    return {filled:BigInt(fill.filledBaseLots),turnover:BigInt(fill.quoteLots),fee:BigInt(fill.feeQuoteLots)};
  });
  const byReference = new Map(variants.map((v, i) => [labVariantRef(v.draft), breakoutPair[i]]));
  const archive = tape.prepare("SELECT 1 FROM sqlite_master WHERE name='paper_archive_v1'").get() ? openPaperArchive(tape) : undefined;
  const recorded = tape.prepare('SELECT delta FROM decisions WHERE run=? AND seq=?');
  const restoredAt = Math.floor((Number(bounds.lo)+Number(bounds.hi))/2);
  const checksum = createHash('sha256');
  const inputs = createHash('sha256');
  const totals = {packets:0,windows:0,decisions:0,intents:0,fills:0,fundingRows:0,nonzeroFunding:0,freshSnapshots:0};
  for (const row of tape.prepare("SELECT seq,at,payload FROM packets WHERE market='SOL-PERP' AND seq>? AND seq<=? ORDER BY seq").iterate(startSeq,throughSeq)) {
    const seq = Number(row.seq), at = Number(row.at);
    const raw = String(row.payload || archive?.read('packet','SOL-PERP',seq));
    inputs.update(JSON.stringify([seq,at,raw])).update('\n');
    totals.packets++;
    const event: DirectionalShadowInput = JSON.parse(raw);
    if (event.kind === 'funding' && event.effectiveAt <= start) continue;
    const old = legacy.apply(event,at), next = current.apply(event,at);
    if (pairFile === tapeFile) {
      const stored = recorded.get(original.id,seq);
      if (stored) assert.deepEqual(JSON.parse(String(stored.delta || archive?.read('decision',original.id,seq))),JSON.parse(JSON.stringify(old)), 'Recorded ledger at '+seq);
      else assert.ok(Object.values(old).every(rows=>!rows?.length),'Unrecorded legacy delta at '+seq);
    }
    for (const fill of old.accounts) fills.set(fill.reference,fill);
    adapter.ingest(adapter.next(event.kind === 'book' ? {...event,observedAt:at} : event,at));
    const prepared = adapter.takeContinuousChanges();
    assert.equal(fills.size,0,'Unconsumed recorded fill at '+seq);
    assert.deepEqual(prepared.decisions,next.decisions,'Recorded settlement changed a decision at '+seq);
    assert.deepEqual(prepared.intents,next.intents,'Recorded settlement changed an order at '+seq);
    assert.deepEqual(prepared.funding,next.funding,'Recorded settlement changed funding at '+seq);
    for (const order of prepared.intents) {
      assert.ok(order.terms && event.kind === 'book');
      const id = clientOrderId(frozen.strategyDigests[variants.findIndex(v=>labVariantRef(v.draft)===order.reference)],order.decisionAt,event.book.slot,order.leg==='entry'?'buy':'sell');
      const venue = {...source.execution.marketRules,now:order.decisionAt,slot:BigInt(event.book.slot)};
      const packet = unsignedSolIoc({...order.terms,market:'SOL-PERP',leg:order.leg,decisionAt:order.decisionAt,slot:event.book.slot,clientOrderId:id},venue);
      assert.equal(packet.numBaseLots,BigInt(order.terms.requestedBaseLots));
      assert.equal(packet.priceInTicks*BigInt(venue.tickSize)*10n**BigInt(venue.baseLotsDecimals),BigInt(order.terms.limitPriceQuoteLotsPerUnit));
      unsignedOrders++;
    }
    const before = {
      windows: old.windows ?? [],
      decisions: old.decisions.map(d=>[d.reference,d.action,d.alignment,d.dispersionBps]),
      orders: old.intents.map(o=>[o.reference,o.leg,o.price,o.lots]),
      fills: old.accounts.map(f=>[f.reference,f.leg,f.filledBaseLots,f.quoteLots,f.feeQuoteLots]),
      funding: old.funding.map(f=>[f.reference,f.paymentQuoteLots]),
    };
    const after: typeof before = {
      windows: next.windows ?? [],
      decisions: next.decisions.map(d=>[byReference.get(d.reference)!,d.action,d.alignment,d.dispersionBps]),
      orders: next.intents.map(o=>[byReference.get(o.reference)!,o.leg,o.terms!.limitPriceQuoteLotsPerUnit,o.terms!.requestedBaseLots]),
      fills: next.accounts.filter(f=>BigInt(f.filledBaseLots)>0n).map(f=>[byReference.get(f.reference)!,f.leg,f.filledBaseLots,f.quoteLots,f.feeQuoteLots]),
      funding: next.funding.map(f=>[byReference.get(f.reference)!,f.paymentQuoteLots]),
    };
    assert.deepEqual(after,before,'Ledger mismatch at packet '+seq);
    totals.windows += after.windows.length;
    totals.decisions += after.decisions.length;
    totals.intents += after.orders.length;
    totals.fills += after.fills.length;
    totals.fundingRows += after.funding.length;
    totals.nonzeroFunding += after.funding.filter(f=>BigInt(f[1])!==0n).length;
    totals.freshSnapshots += after.windows.filter(w=>w.snapshot_usable).length;
    if (Object.values(after).some(values=>values.length)) checksum.update(JSON.stringify([seq,at,after])).update('\n');
    if (!recovered && seq >= restoredAt) {
      current = directionalPaperAccount(lock, structuredClone(current.checkpoint()), directionalArtifacts(store).load(source,frozen).startDirectionalShadow);
      recovered = true;
    }
  }
  const fields = ['fills','closed','position','feesUsd','fundingUsd','closedNetUsd','netUsd','windows','tradedWindows'] as const;
  assert.ok(recovered && totals.windows > 0, 'Replay requires a populated decision window and a restored checkpoint.');
  const summary = current.summary().variants.map((r,i)=>{
    const previous = legacy.summary().variants[i];
    for (const field of fields) assert.equal(r[field],previous[field],r.name+' '+field);
    return {name:r.name,...Object.fromEntries(fields.map(field=>[field,r[field]]))};
  });
  console.log(JSON.stringify({startSeq,throughSeq:bounds.hi,inputSha256:inputs.digest('hex'),ledgerSha256:checksum.digest('hex'),graphSha256:lock.signalGraphSha256,strategyDigests:frozen.strategyDigests,unsignedOrders,recovered,...totals,summary},null,2));
} finally {
  store.close();
  tape.close();
  pair.close();
}
