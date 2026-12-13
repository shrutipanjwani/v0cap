import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { document } from '@market-reps/execution';
import { readPublishedFunding } from '@market-reps/execution/phoenix';
import { openSolArena } from './sol-arena.ts';
import { openSolPromotion } from './sol-promotion.ts';
import { createPilotVenue, getPilotBook, openPilotBookFeed } from './phoenix-pilot-venue.ts';

export type StagedRelay = { owner: string; program: string; relay: string; strategyDigest: string };

export async function runSelectedPilot(args: string[], staged?: StagedRelay) {
  const [id, ...flags] = args;
  const scoped = flags[0] === '--scoped';
  const grantPath = scoped ? flags[1] : undefined;
  const dispatch = scoped ? flags.slice(2) : flags;
  const [mode, signer] = dispatch;
  if (!id || (scoped && !grantPath) || !((mode === '--unsigned' && dispatch.length === 1) || (mode === '--signer' && dispatch.length === 2 && signer)))
    throw new Error('Use maker:pilot -- promote PROMOTION_ID [--scoped GRANT.json] --unsigned or --signer /path/to/wallet-signer.');
  if (staged && (!grantPath || mode !== '--unsigned')) throw new Error('This relay is staged for scoped unsigned preparation only.');
  const root = process.env.V0CAP_THESIS_DIR || fileURLToPath(new URL('../../../.market-reps/theses', import.meta.url));
  const arena = openSolArena(root);
  try {
    const selected = await arena.approved(id, 'solana-mainnet');
    if (staged && (staged.owner !== selected.terms.wallet || staged.strategyDigest !== selected.artifact.digest))
      throw new Error('Promotion differs from the staged owner or frozen strategy.');
    const venue = await createPilotVenue(selected.terms.wallet);
    await Promise.all([venue.verifyNetwork(), venue.prepareDirectionalMetadata()]);
    const relay = grantPath ? await venue.scopedRelayVenue(grantPath, selected.artifact.digest, mode === '--signer', staged) : undefined;
    const worker = openSolPromotion(selected, relay ? { ...venue, ...relay } : venue);
    const feed = relay ? openPilotBookFeed() : undefined;
    try {
      await relay?.warm();
      const rules = await venue.readRules();
      const sign =
        mode === '--signer'
          ? async (wire: { transaction: string }, order: unknown) =>
              new Promise<string>((ok, fail) => {
                const child = execFile(resolve(signer!), [], { timeout: 10_000, maxBuffer: 32_768 }, (err, stdout) => {
                  if (err) fail(new Error('Wallet signer declined or failed.'));
                  else ok(stdout.trim());
                });
                child.stdin?.on('error', fail);
                child.stdin?.end(document({ terms: selected.terms, order, wire }));
              })
          : undefined;
      const result = await driveSolWorker(worker, {
        warm: relay?.warm, entryDeadline: selected.terms.entryDeadline, sign,
        book: feed ? feed.next : () => getPilotBook().catch(() => undefined),
        funding: now => readPublishedFunding(rules, now - 7_200_000, now, new AbortController().signal),
      });
      if (result) return result;
      return { promotion: id, digest: selected.artifact.digest, ...worker.state() };
    } finally {
      worker.close();
      await feed?.close();
    }
  } finally {
    arena.close();
  }
}

export async function driveSolWorker(worker: ReturnType<typeof openSolPromotion>, input: {
  entryDeadline: number;
  book(): Promise<Awaited<ReturnType<typeof getPilotBook>> | null | undefined>;
  funding(now: number): Promise<readonly { at: number; fundingQuoteLotsPerBaseLot: bigint }[]>;
  warm?: () => Promise<void>;
  sign?: Parameters<typeof worker.advance>[0];
}) {
  let fundedAt = Math.max(
    0,
    ...worker.rows().flatMap((r) => (r.packet.event.kind === 'funding' ? [r.packet.event.effectiveAt] : [])),
  );
  let fundingRetry = 0;
  let gap = false;
  while (!worker.finished()) {
    if (worker.state().pending) {
      const result = await worker.advance(input.sign);
      if (result.state === 'unsigned' || result.state === 'awaiting-signed-worker') return result;
      if (['blockhash-expired', 'approval-expired', 'risk-blocked'].includes(result.state))
        throw new Error('Dispatch requires reconciliation. Resume the same promotion. State: ' + result.state);
    } else {
      const now = Date.now();
      if (now - fundedAt >= 3_600_000 && now >= fundingRetry) {
        fundingRetry = now + 15_000;
        try {
          const points = await input.funding(now);
          for (const point of points)
            if (point.at > fundedAt) {
              worker.record(
                {
                  kind: 'funding',
                  effectiveAt: point.at,
                  rateQuoteLotsPerBaseLot: String(point.fundingQuoteLotsPerBaseLot),
                },
                Date.now(),
              );
              fundedAt = point.at;
            }
        } catch {
          worker.record({ kind: 'funding-gap' }, Date.now());
        }
      }
      await input.warm?.();
      const frame = await input.book();
      if (frame === null) {
        if (Date.now() >= input.entryDeadline && worker.state().positionBaseLots === '0') worker.record({ kind: 'timer' }, Date.now());
        continue;
      }
      if (frame) {
        worker.record({ kind: 'book', book: frame.book }, frame.receivedAt);
        gap = false;
      } else {
        worker.record(gap ? { kind: 'timer' } : { kind: 'gap' }, Date.now());
        gap = true;
      }
      if (worker.state().pending) continue;
    }
    await delay(250);
  }
}
