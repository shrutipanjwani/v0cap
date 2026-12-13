import { fork } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify from 'fastify';
import { Side, createMarketConfigBuilder } from '@ellipsis-labs/rise';
import { resolveSdkLocalnetProgramPaths, SdkLocalnetContext } from '@ellipsis-labs/rise/litesvm';
import { FailedTransactionMetadata } from 'litesvm';
import {
  address,
  appendTransactionMessageInstruction,
  compileTransaction,
  createTransactionMessage,
  getAddressEncoder,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  getTransactionDecoder,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type KeyPairSigner,
  type Signature,
} from '@solana/kit';
import { document, sha256 } from '@market-reps/execution';
import type { SolInput } from '@market-reps/execution/phoenix/sol-program';
import { openEvidenceStore } from '../evidence.ts';
import { openTheses } from '../thesis-store.ts';
import { registerTheses } from '../thesis.ts';
import { openSolArena, type PromotionTerms } from '../sol-arena.ts';
import { openSolSession, replaySolSession } from '../sol-session.ts';
import { recordSolPaperBook } from '../sol-paper.ts';
import { openSolPromotion, type PromotionVenue, type Wire } from '../sol-promotion.ts';
import { solIocInstruction } from '../sol-ioc.ts';
import { finalizedSolFill } from '../sol-settlement.ts';

if (!process.argv[2]) throw new Error('Supply a new local proof directory.');
const directory = resolve(process.argv[2]);
await mkdir(directory, { mode: 0o700 });
process.env.V0CAP_THESIS_DIR = directory;
process.env.MARKET_REPS_EVIDENCE_DB = ':memory:';
const fixture = await SdkLocalnetContext.builder(resolveSdkLocalnetProgramPaths())
  .market(
    createMarketConfigBuilder()
      .symbol('SOL')
      .baseLotDecimals(2)
      .tickSizeInQuoteLotsPerBaseLot(100n)
      .fees({ takerFeeMicro: 350, makerFeeMicro: 0 })
      .build(),
  )
  .build();
fixture.vm.warpToSlot(1n);
await fixture.removeSplineLiquidity('SOL');
const maker = fixture.getActor('orderbookTrader');
const taker = fixture.getActor('taker0');
const wallet = address(taker.pubkey);
const signer = fixture.getSigner(taker.seed) as KeyPairSigner;
const signBytes = async (bytes: Uint8Array<ArrayBuffer>) =>
  Buffer.from(await crypto.subtle.sign('Ed25519', signer.keyPair.privateKey, bytes));
const bid = await fixture.limitOrder(maker, 'SOL', Side.Bid, 1, 99.99);
const ask = await fixture.limitOrder(maker, 'SOL', Side.Ask, 1, 100.01);
await fixture.trySend([bid, ask], maker);
const metadata = await fixture.metadata();
const market = metadata.getMarket('SOL')!;
const beforeBalance = fixture.vm.getBalance(wallet)!;
let sends = 0;
let signatures = 0;
const fees = new Map<string, bigint>();
const venue: PromotionVenue = {
  wallet,
  cluster: 'phoenix-litesvm',
  slot: async () => fixture.vm.getClock().slot,
  blockHeight: async () => 1n,
  async prepareDirectional(order, program) {
    const ix = solIocInstruction(
      order,
      program,
      {
        symbol: 'SOL',
        baseLotsDecimals: market.baseLotDecimals,
        tickSize: Number(market.tickSize),
        position: (await fixture.position(taker, 'SOL')).baseLots,
        slot: fixture.vm.getClock().slot,
        now: Date.now(),
      },
      {
        programAddress: metadata.keys.programId,
        globalConfigurationAddress: metadata.keys.globalConfig,
        logAuthorityAddress: fixture.fixture.addresses.logAuthority,
        trader: wallet,
        traderAccount: taker.traderAccount,
        perpAssetMap: metadata.keys.perpAssetMap,
        orderbook: market.marketPubkey,
        splineCollection: market.splinePubkey,
        globalTraderIndex: metadata.keys.globalTraderIndex,
        activeTraderBuffer: metadata.keys.activeTraderBuffer,
      },
    );
    const tx = compileTransaction(
      appendTransactionMessageInstruction(
        ix,
        setTransactionMessageLifetimeUsingBlockhash(
          {
            blockhash: fixture.vm.latestBlockhash(),
            lastValidBlockHeight: 150n,
          },
          setTransactionMessageFeePayer(wallet, createTransactionMessage({ version: 0 })),
        ),
      ),
    );
    return {
      transaction: getBase64EncodedWireTransaction(tx),
      signerPublicKey: Buffer.from(getAddressEncoder().encode(wallet)).toString('base64'),
      lastValidBlockHeight: '150',
      networkFeeLamports: '5000',
    };
  },
  async broadcast(signed) {
    const tx = getTransactionDecoder().decode(Buffer.from(signed, 'base64'));
    const before = fixture.vm.getBalance(wallet)!;
    const result = fixture.vm.sendTransaction(tx);
    assert.ok(!(result instanceof FailedTransactionMetadata), result.toString());
    const sig = getBase58Decoder().decode(result.signature()) as Signature;
    fees.set(sig, before - fixture.vm.getBalance(wallet)!);
    sends++;
    return sig;
  },
  async status(sig) {
    const result = fixture.vm.getTransaction(sig);
    return result
      ? {
          slot: 1n,
          confirmationStatus: 'finalized',
          err: result instanceof FailedTransactionMetadata ? result.err() : null,
        }
      : null;
  },
  async settled(order, saved) {
    const result = fixture.vm.getTransaction(saved.signature);
    assert.ok(result && !(result instanceof FailedTransactionMetadata));
    const groups = result.innerInstructions().map((group, index) => ({
      index,
      instructions: group.map((raw) => ({
        programIdIndex: raw.instruction().programIdIndex(),
        data: getBase58Decoder().decode(raw.instruction().data()),
        stackHeight: raw.stackHeight(),
      })),
    }));
    const fill = finalizedSolFill(order, saved.signed, metadata.keys.programId, groups, false);
    return {
      ...fill,
      slot: '1',
      networkFeeLamports: String(fees.get(saved.signature)),
      positionBaseLots: String((await fixture.position(taker, 'SOL')).baseLots),
    };
  },
};
async function signWire(wire: Wire) {
  signatures++;
  const bytes = Buffer.from(wire.transaction, 'base64');
  (await signBytes(Uint8Array.from(bytes.subarray(65)))).copy(bytes, 1);
  return bytes.toString('base64');
}
const book = (at: number, low = false): Extract<SolInput, { kind: 'book' }>['book'] => ({
  timestamp: at,
  slot: 1,
  slotIndex: 0,
  bids: [[low ? 99.93 : 99.99, 1]],
  asks: [[low ? 99.95 : 100.01, 1]],
});
const funding = (at: number): Extract<SolInput, { kind: 'funding' }> => ({
  kind: 'funding',
  effectiveAt: Math.floor(at / 3_600_000) * 3_600_000,
  rateQuoteLotsPerBaseLot: '0',
});
const app = Fastify();
const evidence = openEvidenceStore();
await registerTheses(app, evidence, undefined, async (artifact, folder, _seconds, session) => {
  const recording = process.argv[3];
  const source = recording ? replaySolSession(resolve(recording), artifact) : undefined;
  const t = source?.startedAt ?? Date.now() - 16_000;
  const paper = openSolSession(join(folder, 'session.sqlite'), artifact, session, t, 'phoenix-paper');
  try {
    if (source && recording) {
      assert.equal(source.venue, 'phoenix-paper');
      let books = 0;
      replaySolSession(resolve(recording), artifact, ({ packet }) => {
        const { event, receivedAt } = packet;
        if (event.kind === 'book') {
          recordSolPaperBook(paper, artifact.manifest.program, event.book, receivedAt);
          books++;
        } else if (event.kind !== 'settlement') paper.record(event, receivedAt);
      });
      assert.equal(paper.state().cashQuoteLots, source.cashQuoteLots);
      return { books, fundingError: undefined, ...paper.state() };
    }
    paper.record(funding(t), t);
    for (const [offset, low] of [
      [0, true],
      [4000, false],
      [14_001, false],
    ] as const)
      recordSolPaperBook(paper, artifact.manifest.program, book(t + offset, low), t + offset);
    return { books: 3, fundingError: undefined, ...paper.state() };
  } finally {
    paper.close();
  }
});
const origin = process.env.V0CAP_ARENA_ORIGIN || 'https://v0cap.trade';
const challenge = await app.inject({
  method: 'POST',
  url: '/api/identity/challenge',
  headers: { origin },
  payload: { wallet },
});
const verify = await app.inject({
  method: 'POST',
  url: '/api/identity/verify',
  headers: { origin, cookie: challenge.cookies[0].name + '=' + challenge.cookies[0].value },
  payload: { signature: (await signBytes(Buffer.from(challenge.json().message))).toString('base64') },
});
assert.equal(verify.statusCode, 200);
const sessionCookie = verify.cookies.find((c) => c.name === 'v0session')!;
const owner = { authorization: 'Bearer wallet-session', cookie: 'v0session=' + sessionCookie.value, origin };
const store = openTheses(directory);
const grant = store.requestAgent('SOL pilot', 'Codex');
const thesis = store.approvePairing(grant.id, { owner: wallet, keys: [wallet] }, 'SOL-PERP', 5, 'public');
store.close();
const root = '/api/theses/' + thesis;
const agent = { authorization: 'Bearer ' + grant.token, accept: 'application/json, text/event-stream' };
async function tool(name: string, args: object) {
  const response = await app.inject({
    method: 'POST',
    url: root + '/mcp',
    headers: agent,
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
  });
  assert.equal(response.statusCode, 200);
  assert.ok(!response.json().result.isError, response.json().result.content[0].text);
  return JSON.parse(response.json().result.content[0].text);
}
const submission = JSON.parse(
  await readFile(new URL('../../fixtures/sol-agent-momentum.json', import.meta.url), 'utf8'),
);
const proposed = await tool('submit_variant', submission);
const started = await tool('start_frozen_sol_paper', {
  reviewedVersion: proposed.version,
  reference: 'draft:' + submission.rules_json.variantId,
});
let runs = await tool('get_frozen_sol_runs', {});
for (let n = 0; runs[0]?.status === 'running' && n < 100; n++) {
  await delay(20);
  runs = await tool('get_frozen_sol_runs', {});
}
assert.equal(runs[0].status, 'complete');
const board = (await app.inject({ url: '/api/arena/simulations' })).json() as { id: string; eligible: boolean }[];
assert.ok(!board.some((r) => r.id === started.id));
const publish = (published: boolean, headers: Record<string, string>) =>
  app.inject({
    method: 'PUT',
    url: root + '/publications/' + started.id,
    headers,
    payload: { published },
  });
assert.equal((await publish(true, { ...agent, origin })).statusCode, 403);
const sibling = await tool('start_frozen_sol_paper', {
  reviewedVersion: proposed.version,
  reference: 'draft:' + submission.rules_json.variantId,
});
assert.notEqual(sibling.id, started.id);
assert.equal((await publish(true, owner)).statusCode, 200);
const publishedBoard = async () =>
  (await app.inject({ url: '/api/arena/simulations' })).json() as { id: string; eligible: boolean }[];
assert.deepEqual(
  (await publishedBoard()).map((r) => [r.id, r.eligible]),
  [[started.id, true]],
);
assert.equal((await publish(false, owner)).statusCode, 200);
assert.ok(!(await publishedBoard()).some((r) => r.id === started.id));
const route = root + '/sol-runs/' + started.id + '/promotions';
const selection = { wallet, cluster: 'phoenix-litesvm', digest: started.digest };
assert.equal((await app.inject({ method: 'POST', url: route, headers: agent, payload: selection })).statusCode, 403);
assert.equal(
  (await app.inject({ method: 'POST', url: route, headers: owner, payload: { ...selection, digest: '0'.repeat(64) } }))
    .statusCode,
  409,
);
const selected = await app.inject({ method: 'POST', url: route, headers: owner, payload: selection });
assert.equal(selected.statusCode, 200, selected.body);
const { terms, message } = selected.json() as { terms: PromotionTerms; message: string };
assert.equal(message, document(terms));
const approve = async (message: unknown) =>
  app.inject({
    method: 'POST',
    url: root + '/sol-promotions/' + terms.id + '/approval',
    headers: owner,
    payload: { signature: (await signBytes(Buffer.from(document(message)))).toString('base64') },
  });
assert.equal((await approve({ ...terms, maxEntryQuoteLots: '9000000' })).statusCode, 409);
assert.equal((await approve(terms)).statusCode, 200);
await app.close();
evidence.close();
const arena = openSolArena(directory);
const open = async () => openSolPromotion(await arena.approved(terms.id, 'phoenix-litesvm'), venue);
await assert.rejects(() => arena.approved(terms.id, 'solana-mainnet'));
const child = fork(
  new URL('./sol-crash-worker.' + (import.meta.url.endsWith('.ts') ? 'ts' : 'js'), import.meta.url),
  [directory, terms.id, wallet],
  { serialization: 'advanced', stdio: ['ignore', 'inherit', 'inherit', 'ipc'] },
);
await new Promise<void>((ok, fail) => {
  let executed = false;
  const timeout = setTimeout(() => {
    child.kill('SIGKILL');
    fail(new Error('Crash probe timed out.'));
  }, 25_000);
  child.once('error', fail);
  child.once('exit', (_code, signal) => {
    clearTimeout(timeout);
    if (executed && signal === 'SIGKILL') ok();
    else fail(new Error('Worker exited before the signed entry reached Phoenix.'));
  });
  child.on('message', async (msg: { method: string; args: unknown[] }) => {
    try {
      let result: unknown;
      switch (msg.method) {
        case 'slot':
          result = await venue.slot();
          break;
        case 'blockHeight':
          result = await venue.blockHeight();
          break;
        case 'status':
          result = await venue.status(msg.args[0] as Signature);
          break;
        case 'prepare':
          result = await venue.prepareDirectional(...(msg.args as Parameters<PromotionVenue['prepareDirectional']>));
          break;
        case 'sign':
          result = await signWire(msg.args[0] as Wire);
          break;
        case 'broadcast':
          await venue.broadcast(String(msg.args[0]));
          executed = true;
          child.kill('SIGKILL');
          return;
        default:
          throw new Error('Unexpected crash-probe method.');
      }
      child.send({ result });
    } catch (error) {
      child.kill('SIGKILL');
      fail(error);
    }
  });
});
let worker = await open();
try {
  await assert.rejects(open);
  assert.equal((await fixture.position(taker, 'SOL')).baseLots, 1n);
  assert.ok(worker.state().pending);
  assert.equal((await worker.advance(signWire)).state, 'settled');
  assert.equal(signatures, 1);
  assert.equal(sends, 1);
  await delay(10_005);
  const closeAt = Date.now();
  assert.equal(worker.record({ kind: 'book', book: book(closeAt) }, closeAt)?.leg, 'exit');
  assert.equal((await worker.advance(signWire)).state, 'rpc-accepted');
  assert.equal((await worker.advance(signWire)).state, 'settled');
  worker.close();
  worker = await open();
  assert.ok(worker.finished());
  assert.equal(sends, 2);
  assert.equal(signatures, 2);
  assert.equal((await fixture.position(taker, 'SOL')).baseLots, 0n);
  const rows = worker.rows();
  const orders = rows.flatMap((r) => (r.order ? [r.order] : []));
  const confirmations = rows
    .filter((r) => r.packet.event.kind === 'settlement')
    .map((r) => ({ account: r.packet.event, ...JSON.parse(r.evidence!) }));
  assert.equal(confirmations.length, 2);
  assert.ok(confirmations.every((r) => r.approval === sha256(document(terms))));
  const receipt = {
    cluster: venue.cluster,
    paperSource: process.argv[3] ? 'captured Phoenix forward journal' : 'local two-sided market',
    signer: wallet,
    clusterGenesis: 'local fixture',
    arenaRun: started.id,
    digest: terms.digest,
    paperEvidence: terms.evidence,
    promotion: terms.id,
    approval: sha256(document(terms)),
    orders,
    confirmations,
    broadcasts: sends,
    walletTransactionSignatures: signatures,
    entryWorkerExit: 'SIGKILL after execution before RPC reply',
    networkFeeLamports: String(beforeBalance - fixture.vm.getBalance(wallet)!),
    ...worker.state(),
  };
  await writeFile(join(directory, 'receipt.json'), document(receipt), { flag: 'wx', mode: 0o600 });
  console.log(document(receipt));
} finally {
  worker.close();
  arena.close();
}
