import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { QUOTE_LOTS_PER_USD } from '@ellipsis-labs/rise';
import { arenaMarkets, labVariantRef, marketBase } from '@market-reps/arena-contract';
import type { ArenaMarket, LabKind, ThesisTrial } from '@market-reps/arena-contract';
import { phoenixRulesSnapshot } from '@market-reps/execution/phoenix/tape';
import { hasVerifiedForwardLock, isVerifiedPrivateRound } from './capital-readiness.ts';
import { readRecordedReplayRules } from './fill-replay.ts';
import { encodeSimulatedFill, fundingReplayPolicy, runFundedReplay } from './funded-replay.ts';
import { parsePhoenixFunding } from './phoenix-funding-tape.ts';
import { phoenixBasisFile } from './phoenix-basis.ts';
import { canonicalJson, document, ndjson } from './replay-artifact.ts';
import { loadStrategyLab } from './strategy-evaluation.ts';

const protocol = 'v0cap-phoenix-replay-seal-v1';
const fundedProtocol = 'v0cap-phoenix-replay-seal-v2';
const requiredInputs = ['round-lock.json', 'phoenix-market-rules.json', 'phoenix.ndjson', 'phoenix-fills.ndjson', 'perp-context.json'] as const;
const liveFills = 'phoenix-live-fills.ndjson';
const orderedMarket = 'market-events.ndjson';
const fundingHistory = 'phoenix-funding-history.json';
const sha256Pattern = /^[a-f0-9]{64}$/;
const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
type FileIdentity = { bytes: number; sha256: string };
type FrozenRound = Omit<ThesisTrial, 'report' | 'error'> & { execution: NonNullable<ThesisTrial['execution']> };
type ReplayManifest = {
  protocol: typeof protocol | typeof fundedProtocol;
  evaluator: 'strategy-lab-replay-v1' | 'strategy-lab-replay-v2';
  market: ArenaMarket;
  engine: Awaited<ReturnType<typeof identifyEngine>>;
  inputs: Record<string, FileIdentity>;
  tapeId: string;
  roundCommitment: string;
  strategy: { kind: LabKind; fingerprint: string; reference?: string };
  archivedReportSha256: string;
  fundingPolicy?: typeof fundingReplayPolicy;
};

const identify = (data: Uint8Array): FileIdentity => ({ bytes: data.byteLength, sha256: sha256(data) });

async function identifyCode(directory: string, extension: string) {
  const files = (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile() && extname(entry.name) === extension && !entry.name.endsWith('.d.ts'))
    .map(entry => join(entry.parentPath, entry.name).slice(directory.length + 1)).sort();
  if (!files.length) throw new Error('The replay build has no identifiable engine files.');
  return sha256(canonicalJson(await Promise.all(files.map(async name => [name, sha256(await readFile(join(directory, name)))]))));
}

async function identifyEngine() {
  const contracts = fileURLToPath(import.meta.resolve('@market-reps/arena-contract'));
  const execution = fileURLToPath(import.meta.resolve('@market-reps/execution'));
  const rise = fileURLToPath(import.meta.resolve('@ellipsis-labs/rise'));
  const [api, contract, runtime, sdk, dependencies] = await Promise.all([
    identifyCode(import.meta.dirname, extname(import.meta.filename)),
    identifyCode(dirname(contracts), extname(contracts)),
    identifyCode(dirname(execution), extname(execution)),
    identifyCode(dirname(rise), extname(rise)),
    readFile(new URL('../../../package-lock.json', import.meta.url)).then(sha256),
  ]);
  return { node: process.version, apiSha256: api, contractSha256: contract, executionSha256: runtime, riseSha256: sdk, dependencyLockSha256: dependencies };
}

async function readRegularFile(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error('Replay input must be a regular file: ' + path);
    return await file.readFile();
  } finally {
    await file.close();
  }
}

const writePrivate = (directory: string, name: string, data: string | Uint8Array) =>
  writeFile(join(directory, name), data, { flag: 'wx', mode: 0o600, flush: true });

async function createOutput<T>(directory: string, write: () => Promise<T>) {
  await mkdir(directory, { mode: 0o700 });
  try { return await write(); }
  catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

async function openFrozenReplay(folder: string, manifest: ReplayManifest) {
  const lock = JSON.parse(await readFile(join(folder, 'round-lock.json'), 'utf8')) as FrozenRound;
  if (lock.status !== 'complete' || lock.commitment !== manifest.roundCommitment || !hasVerifiedForwardLock(lock) || (lock.execution.market ?? 'SOL-PERP') !== manifest.market ||
      !lock.variants.some(rule => rule.draft.kind === manifest.strategy.kind &&
        labVariantRef(rule.draft) === (manifest.strategy.reference ?? manifest.strategy.kind) &&
        rule.ruleFingerprint === manifest.strategy.fingerprint)) {
    throw new Error('The selected strategy does not match the original forward lock.');
  }
  const rules = await readRecordedReplayRules(join(folder, 'phoenix-market-rules.json'));
  const replay = await loadStrategyLab(folder, lock.execution, rules, manifest.market, lock.exitCoverage ? lock.endsAt : undefined);
  if (replay.tapeId !== manifest.tapeId || replay.captureStartedAt < lock.lockedAt) {
    throw new Error('The Phoenix tape does not match the archived round or predates its lock.');
  }
  return { lock, rules, replay };
}

export async function sealReplay(tape: string, archivedRound: string, reference: string, destination: string, funding?: string) {
  const round = JSON.parse((await readRegularFile(archivedRound)).toString('utf8')) as ThesisTrial;
  if (!isVerifiedPrivateRound(round)) throw new Error('Use a completed Arena round with verified forward evidence.');
  const selected = round.variants.find(variant => labVariantRef(variant.draft) === reference);
  if (!selected?.ruleFingerprint) throw new Error('The selected strategy is absent from the frozen round.');
  const { id, status, lockedAt, endsAt, commitment, execution, variants, exitCoverage } = round;
  const lock: FrozenRound = { id, status, lockedAt, endsAt, commitment, execution, variants, ...(exitCoverage && { exitCoverage }) };
  const data = new Map<string, Buffer>([
    ['round-lock.json', Buffer.from(JSON.stringify(lock) + '\n')],
    ['phoenix-market-rules.json', await readRegularFile(execution.marketRules ? join(tape, 'phoenix-market-rules.json') : fileURLToPath(phoenixRulesSnapshot))],
  ]);
  for (const name of requiredInputs.slice(2)) data.set(name, await readRegularFile(join(tape, name)));
  for (const input of [liveFills, phoenixBasisFile, orderedMarket]) {
    try { data.set(input, await readRegularFile(join(tape, input))); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  if (funding) data.set(fundingHistory, await readRegularFile(funding));
  const manifest: ReplayManifest = {
    protocol: funding ? fundedProtocol : protocol, evaluator: round.report.protocol, market: round.report.market, engine: await identifyEngine(),
    inputs: Object.fromEntries([...data].map(([name, bytes]) => [name, identify(bytes)])),
    tapeId: round.report.tapeId, roundCommitment: commitment,
    strategy: { kind: selected.draft.kind, fingerprint: selected.ruleFingerprint, ...(selected.draft.variantId && { reference }) },
    archivedReportSha256: sha256(document(round.report)),
    ...(funding && { fundingPolicy: fundingReplayPolicy }),
  };
  return createOutput(destination, async () => {
    for (const [name, bytes] of data) await writePrivate(destination, name, bytes);
    const { rules, replay } = await openFrozenReplay(destination, manifest);
    if (funding) {
      const history = parsePhoenixFunding(data.get(fundingHistory)!.toString('utf8'), rules.baseLotsDecimals, marketBase(manifest.market));
      if (history.from > replay.captureStartedAt || history.through < replay.features().to) {
        throw new Error('The Phoenix funding history must cover the entire archived market tape.');
      }
    }
    const content = document(manifest);
    await writePrivate(destination, 'manifest.json', content);
    return { manifest: join(destination, 'manifest.json'), manifestSha256: sha256(content), tapeId: manifest.tapeId, strategy: manifest.strategy };
  });
}

export async function runSealedReplay(bundle: string, expectedSha256: string, destination: string) {
  const raw = await readRegularFile(join(bundle, 'manifest.json'));
  if (!sha256Pattern.test(expectedSha256) || sha256(raw) !== expectedSha256) throw new Error('The manifest does not match the expected SHA-256 seal.');
  const manifest = JSON.parse(raw.toString('utf8')) as ReplayManifest;
  const inputs = manifest.inputs && Object.keys(manifest.inputs);
  const funded = manifest.protocol === fundedProtocol;
  if ((!funded && manifest.protocol !== protocol) || !['strategy-lab-replay-v1', 'strategy-lab-replay-v2'].includes(manifest.evaluator) || !arenaMarkets.includes(manifest.market) ||
      !inputs || !requiredInputs.every(name => inputs.includes(name)) ||
      inputs.includes(fundingHistory) !== funded || manifest.fundingPolicy !== (funded ? fundingReplayPolicy : undefined) ||
      inputs.some(name => !requiredInputs.some(required => required === name) && name !== liveFills && name !== fundingHistory && name !== phoenixBasisFile && name !== orderedMarket)) {
    throw new Error('Unsupported replay manifest or input files.');
  }
  if (canonicalJson(manifest.engine) !== canonicalJson(await identifyEngine())) {
    throw new Error('The installed replay engine, dependencies, or Node version differ from the seal.');
  }
  const snapshot = await mkdtemp(join(tmpdir(), 'v0cap-sealed-replay-'));
  try {
    for (const name of inputs) {
      const data = await readRegularFile(join(bundle, name));
      const actual = identify(data);
      const expected = manifest.inputs[name];
      if (actual.bytes !== expected?.bytes || actual.sha256 !== expected?.sha256) throw new Error('Sealed replay input differs: ' + name);
      await writePrivate(snapshot, name, data);
    }
    const { lock, rules, replay } = await openFrozenReplay(snapshot, manifest);
    const fills: ReturnType<typeof encodeSimulatedFill>[] = [];
    const reference = manifest.strategy.reference ?? manifest.strategy.kind;
    const drafts = lock.variants.map(rule => rule.draft);
    const report = replay.evaluate(drafts, lock.commitment, lock.lockedAt, funded ? undefined : (windowStartedAt, family, leg, match) => {
      if (family !== reference || match.filledBaseLots === 0n) return;
      fills.push(encodeSimulatedFill(windowStartedAt, leg, match));
    }, undefined, manifest.evaluator === 'strategy-lab-replay-v2');
    const archivedReportSha256 = sha256(document(report));
    if (archivedReportSha256 !== manifest.archivedReportSha256) throw new Error('Replay did not reproduce the archived paired report.');
    const continuous = funded ? runFundedReplay(replay.continuous(drafts, reference, manifest.evaluator === 'strategy-lab-replay-v2'), lock.execution,
      parsePhoenixFunding(await readFile(join(snapshot, fundingHistory), 'utf8'), rules.baseLotsDecimals, marketBase(manifest.market))) : undefined;
    const decisions = continuous?.decisions ?? report.windows.map(window => {
      const decision = window.decisions.find(row => labVariantRef(row) === reference);
      if (!decision) throw new Error('A replay window is missing the selected strategy.');
      return { windowStartedAt: window.startAt, comparable: window.comparable, observations: window.observations, ...decision };
    });
    const decisionLedger = ndjson(decisions);
    const fillRows = continuous?.fills ?? fills;
    const fillLedger = ndjson(fillRows);
    const fundingLedger = continuous && ndjson(continuous.funding);
    const receipt = {
      protocol: manifest.protocol, manifestSha256: expectedSha256, tapeId: report.tapeId, strategy: manifest.strategy,
      notionalUsd: lock.execution.notionalUsd, bookMaxAgeMs: report.bookMaxAgeMs, baseLotsDecimals: rules.baseLotsDecimals,
      quoteLotsPerUsd: String(QUOTE_LOTS_PER_USD), archivedReportSha256,
      ...(!continuous && { comparableWindows: report.comparableWindows }),
      decisionRows: decisions.length, fillRows: fillRows.length, decisionLedgerSha256: sha256(decisionLedger), fillLedgerSha256: sha256(fillLedger),
      ...(continuous && fundingLedger !== undefined && { fundingPolicy: manifest.fundingPolicy,
        fundingRows: continuous.funding.length, fundingLedgerSha256: sha256(fundingLedger), accounting: continuous.accounting }),
    };
    return await createOutput(destination, async () => {
      await writePrivate(destination, 'decisions.ndjson', decisionLedger);
      await writePrivate(destination, 'fills.ndjson', fillLedger);
      if (fundingLedger !== undefined) await writePrivate(destination, 'funding.ndjson', fundingLedger);
      await writePrivate(destination, 'receipt.json', document(receipt));
      return receipt;
    });
  } finally {
    await rm(snapshot, { recursive: true, force: true });
  }
}
