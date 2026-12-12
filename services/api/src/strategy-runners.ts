import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { document, sha256 } from '@market-reps/execution';
import { startPhoenixRunner, type MakerEvent, type PaperPacket, type RunnerMarket, type RunnerSpec } from '@market-reps/execution/phoenix';
import { readVerifiedPaperRound } from '@market-reps/execution/phoenix';

type Tape = { rules: RunnerMarket; archiveHash: string; events: MakerEvent[] };
export const runnerPresets = {
  grid: {kind:'grid', levelsPerSide:3, spacingTicks:2, lots:10, maxInventoryLots:30},
  ema: {kind:'ta', barMs:1000, lots:10, capBps:8, rule:{indicator:'ema-cross',fast:3,slow:7}},
  rsi: {kind:'ta', barMs:1000, lots:10, capBps:8, rule:{indicator:'rsi-cross',period:5,enterAbove:30,exitAbove:70}},
} as const satisfies Record<string,RunnerSpec>;

export async function runnerTape(folder?: string): Promise<Tape> {
  if (!folder) return JSON.parse(gunzipSync(await readFile(new URL('../fixtures/btc-paper-runners.json.gz',import.meta.url))).toString());
  const {raw,input,result} = await readVerifiedPaperRound(folder);
  const packets: PaperPacket[] = input.trimEnd().split('\n').map(line=>JSON.parse(line));
  return {rules:JSON.parse(raw).rules,archiveHash:result.receipt.inputSha256,
    events:packets.flatMap(({event})=>event.kind==='market'?[event.update]:[])};
}

export function runPaperStrategy(tape: Tape,spec: RunnerSpec,path: string,maxNew = Infinity) {
  if (maxNew !== Infinity && (!Number.isSafeInteger(maxNew) || maxNew < 0)) throw new Error('Invalid packet budget.');
  if (tape.events.at(-1)?.kind!=='end') throw new Error('Missing recorded end of tape.');
  const tapeHash = sha256(document([tape.archiveHash,tape.events]));
  const runner = startPhoenixRunner(tape.rules,spec,tapeHash);
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS phoenix_strategy_runs(id TEXT PRIMARY KEY, cursor INTEGER NOT NULL, report TEXT NOT NULL) STRICT');
    db.exec('BEGIN IMMEDIATE');
    const saved = db.prepare('SELECT cursor, report FROM phoenix_strategy_runs WHERE id=?').get(runner.runId);
    const prior = Number(saved?.cursor ?? 0);
    const through = Math.min(prior+maxNew,tape.events.length);
    const ingest = (index:number) => { const event=tape.events[index]; runner.ingest({sequence:index+1,receivedAt:event.at,event}); };
    for (let i=0;i<prior;i++) ingest(i);
    if (saved && document(runner.report())!==saved.report) throw new Error('Restored run disagrees with its saved ledger.');
    for (let i=prior;i<through;i++) ingest(i);
    const report=runner.report();
    db.prepare('INSERT INTO phoenix_strategy_runs VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET cursor=excluded.cursor,report=excluded.report')
      .run(runner.runId,through,document(report));
    db.exec('COMMIT');
    return {cursor:through,packets:tape.events.length,...report};
  } finally { db.close(); }
}
