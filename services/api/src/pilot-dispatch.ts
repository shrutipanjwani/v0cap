import { closeSync, openSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { Signature } from '@solana/kit';
import { document } from '@market-reps/execution';

type Kind = 'place' | 'cancel' | `close:${number}` | `ioc:${string}`;
export type PilotDispatchState = 'observed' | 'rpc-accepted' | 'awaiting-rpc' | 'approval-expired' | 'blockhash-expired' | 'risk-blocked';
export class PilotCheckFailed extends Error {}
export type PilotDispatch<T> = { signature: Signature; signed: string; lastValidBlockHeight: string; expiresAt: number; data: T };
type Observation = { slot: bigint; confirmationStatus: 'processed' | 'confirmed' | 'finalized' | null; err: unknown };

export function openPilotDispatches(path: string) {
  closeSync(openSync(path, 'a', 0o600));
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; ' +
    'CREATE TABLE IF NOT EXISTS approved_dispatches (kind TEXT PRIMARY KEY, payload TEXT NOT NULL) STRICT;');
  const read = db.prepare('SELECT payload FROM approved_dispatches WHERE kind = ?');
  const insert = db.prepare('INSERT INTO approved_dispatches VALUES (?, ?) ON CONFLICT(kind) DO NOTHING');
  return {
    get<T>(kind: Kind) {
      const row = read.get(kind);
      return row && JSON.parse(String(row.payload)) as PilotDispatch<T>;
    },
    stage<T>(kind: Kind, dispatch: PilotDispatch<T>) {
      const payload = document(dispatch);
      if (insert.run(kind, payload).changes !== 1 && read.get(kind)?.payload !== payload) {
        throw new Error('A different reviewed transaction is already in the pilot outbox.');
      }
    },
    count() { return Number(db.prepare('SELECT count(*) AS n FROM approved_dispatches').get()?.n); },
    close() { db.close(); },
  };
}

export async function resolvePilotDispatch<T>(dispatch: PilotDispatch<T>, transport: {
  status(signature: Signature): Promise<Observation | null | undefined>;
  blockHeight(): Promise<bigint>;
  broadcast(signed: string): Promise<Signature>;
}, check: (dispatch: PilotDispatch<T>) => Promise<number | void>): Promise<{ state: PilotDispatchState; observation?: Observation; reason?: string }> {
  try {
    const observation = await transport.status(dispatch.signature);
    if (observation) return { state: 'observed', observation };
    const heightLimit = BigInt(dispatch.lastValidBlockHeight);
    if (await transport.blockHeight() > heightLimit) return { state: 'blockhash-expired' };
    if (Date.now() >= dispatch.expiresAt) return { state: 'approval-expired' };
    let freshThrough: number | void;
    try { freshThrough = await check(dispatch); }
    catch (error) { return { state: 'risk-blocked', reason: error instanceof PilotCheckFailed ? error.message : 'The final venue check was unavailable.' }; }
    if (await transport.blockHeight() > heightLimit) return { state: 'blockhash-expired' };
    if (Date.now() >= dispatch.expiresAt) return { state: 'approval-expired' };
    if (freshThrough !== undefined && Date.now() > freshThrough) {
      return { state: 'risk-blocked', reason: 'The book passed its freshness cutoff during the final RPC check.' };
    }

    const signature = await transport.broadcast(dispatch.signed);
    return { state: signature === dispatch.signature ? 'rpc-accepted' : 'awaiting-rpc' };
  } catch { return { state: 'awaiting-rpc' }; }
}
