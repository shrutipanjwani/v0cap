import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getAddressEncoder, address, type Signature } from '@solana/kit';
import { document, sha256 } from '@market-reps/execution';
import type { SolInput, SolOrder, SolProgram } from '@market-reps/execution/phoenix/sol-program';
import { openPilotDispatches, resolvePilotDispatch, type PilotDispatch } from './pilot-dispatch.ts';
import { verifyPilotApproval } from './phoenix-pilot-venue.ts';
import type { openSolArena } from './sol-arena.ts';
import { openSolSession } from './sol-session.ts';

type Approved = Awaited<ReturnType<ReturnType<typeof openSolArena>['approved']>>;
export type Wire = {
  transaction: string;
  signerPublicKey: string;
  networkFeeLamports: string;
  lastValidBlockHeight: string;
  simulationSlot?: string;
};
type Binding = { approval: string; order: SolOrder; wire: Wire };
export type SolSettlement = Omit<Extract<SolInput, { kind: 'settlement' }>, 'kind' | 'clientOrderId'> & {
  networkFeeLamports: string;
  slot: string;
};
export type PromotionVenue = {
  wallet: string;
  scopedRelay?: { program: string; state: string; relay: string; strategyDigest: string };
  cluster: Approved['terms']['cluster'];
  prepareDirectional(order: SolOrder, program: SolProgram): Promise<Wire>;
  slot(): Promise<bigint>;
  blockHeight(): Promise<bigint>;
  broadcast(signed: string): Promise<Signature>;
  status: Parameters<typeof resolvePilotDispatch>[1]['status'];
  settled(order: SolOrder, dispatch: PilotDispatch<Binding>): Promise<SolSettlement | undefined>;
};

export function openSolPromotion(approved: Approved, venue: PromotionVenue) {
  const { artifact, terms, folder } = approved;
  if (venue.wallet !== terms.wallet || venue.cluster !== terms.cluster || artifact.digest !== terms.digest)
    throw new Error('Venue, signer or artifact differs from the approved promotion.');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (venue.scopedRelay && venue.scopedRelay.strategyDigest !== artifact.digest)
    throw new Error('Scoped grant differs from the frozen strategy.');
  const approval = sha256(document(venue.scopedRelay ? { terms, scopedRelay: venue.scopedRelay } : terms));
  const key = terms.cluster + '/' + terms.wallet;
  const locks = new DatabaseSync(join(dirname(dirname(folder)), 'funded-wallets.sqlite'));
  const lease = new DatabaseSync(join(folder, 'worker.sqlite'));
  let run: ReturnType<typeof openSolSession> | undefined;
  let outbox: ReturnType<typeof openPilotDispatches> | undefined;
  try {
    lease.exec('BEGIN IMMEDIATE');
    locks.exec(
      'PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS wallets(wallet TEXT PRIMARY KEY, approval TEXT NOT NULL) STRICT',
    );
    run = openSolSession(join(folder, 'funded.sqlite'), artifact, approval, terms.issuedAt, key);
    outbox = openPilotDispatches(join(folder, 'outbox.sqlite'));
    const journal = run;
    const queue = outbox;
    const finished = () => {
      const state = journal.state();
      return state.entryAttempted && !state.pending && state.positionBaseLots === '0';
    };
    if (!finished()) {
      locks.prepare('INSERT OR IGNORE INTO wallets VALUES(?,?)').run(key, approval);
      if (locks.prepare('SELECT approval FROM wallets WHERE wallet=?').get(key)?.approval !== approval)
        throw new Error('This wallet already has an unreconciled promotion.');
    }
    function release() {
      locks.prepare('DELETE FROM wallets WHERE wallet=? AND approval=?').run(key, approval);
    }
    if (finished()) release();
    const clock = () => Math.max(Date.now(), journal.lastTime());
    function record(event: Exclude<SolInput, { kind: 'settlement' }>, at: number) {
      if (finished()) return;
      if (journal.state().positionBaseLots === '0' && !journal.state().pending && at >= terms.entryDeadline) {
        release();
        throw new Error('Promotion entry window expired.');
      }
      const order = journal.record(event, at);
      if (finished()) release();
      return order;
    }
    async function advance(sign?: (wire: Wire, order: SolOrder) => Promise<string>) {
      const order = journal.pendingOrder();
      if (!order) return { state: finished() ? 'complete' : 'waiting' };
      const id = `ioc:${order.clientOrderId}` as const;
      let saved = queue.get<Binding>(id);
      if (!saved) {
        const expiresAt = Math.min(order.decisionAt + 1000, order.leg === 'entry' ? terms.entryDeadline : Infinity);
        if (Date.now() >= expiresAt) {
          journal.record(
            {
              kind: 'settlement',
              clientOrderId: order.clientOrderId,
              filledBaseLots: '0',
              positionBaseLots: journal.state().positionBaseLots,
              quoteLots: '0',
              feeQuoteLots: '0',
            },
            clock(),
            'expired-before-signing',
          );
          if (finished()) release();
          return { state: 'expired-before-signing' };
        }
        if (queue.count() >= terms.maxTransactions) throw new Error('Approved transaction budget exhausted.');
        const wire = await venue.prepareDirectional(order, artifact.manifest.program);
        const signerKey = Buffer.from(getAddressEncoder().encode(address(venue.scopedRelay?.relay ?? terms.wallet))).toString('base64');
        if (
          wire.signerPublicKey !== signerKey ||
          !/^\d+$/.test(wire.networkFeeLamports) ||
          BigInt(wire.networkFeeLamports) > BigInt(terms.maxNetworkFeeLamports)
        )
          throw new Error('Unexpected wallet or fee.');
        const preparedAt = Date.now();
        const decisionAgeMs = preparedAt - order.decisionAt;
        if (preparedAt >= expiresAt || decisionAgeMs < 0) return { state: 'expired-during-preparation', decisionAgeMs };
        if (!sign) return { state: 'unsigned', wire, order, terms, preparedAt, decisionAgeMs };
        const signed = await sign(wire, order);
        const signature = await verifyPilotApproval(wire, signed);
        if (Date.now() >= expiresAt) return { state: 'signature-expired' };
        saved = {
          signed,
          signature,
          lastValidBlockHeight: wire.lastValidBlockHeight,
          expiresAt,
          data: { approval, order, wire },
        };
        queue.stage(id, saved);
      }
      if (
        saved.data.approval !== approval ||
        document(saved.data.order) !== document(order) ||
        (await verifyPilotApproval(saved.data.wire, saved.signed)) !== saved.signature
      )
        throw new Error('Persisted dispatch binding mismatch.');
      if (!sign) return { state: 'awaiting-signed-worker', signature: saved.signature };
      const delivery = await resolvePilotDispatch(saved, venue, async () => {
        const slot = await venue.slot();
        if (slot < BigInt(order.slot) || slot > BigInt(order.slot) + 4n) throw new Error('IOC slot expired.');
        return order.decisionAt + 1000;
      });
      if (delivery.state !== 'observed' || delivery.observation?.confirmationStatus !== 'finalized')
        return { state: delivery.state, signature: saved.signature };
      const receipt = await venue.settled(order, saved);
      if (!receipt) return { state: 'awaiting-account', signature: saved.signature };
      if (
        BigInt(receipt.networkFeeLamports) > BigInt(terms.maxNetworkFeeLamports) ||
        BigInt(receipt.slot) !== delivery.observation.slot
      )
        throw new Error('Finalized fee or slot disagrees with the approval.');
      const { slot, networkFeeLamports, ...account } = receipt;
      journal.record(
        { kind: 'settlement', clientOrderId: order.clientOrderId, ...account },
        clock(),
        document({ approval, signature: saved.signature, slot, networkFeeLamports }),
      );
      if (finished()) release();
      return { state: 'settled', signature: saved.signature };
    }
    return {
      record,
      advance,
      finished,
      state: journal.state,
      rows: journal.rows,
      close() {
        queue.close();
        journal.close();
        lease.close();
        locks.close();
      },
    };
  } catch (error) {
    outbox?.close();
    run?.close();
    lease.close();
    locks.close();
    throw error;
  }
}
