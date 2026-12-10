import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAddress } from '@solana/kit';
import { describeLabRule, labRulePayload, labSignals } from '@market-reps/arena-contract';
import type { DevnetReleaseReview, DevnetReleaseTerms, LabDraft, Thesis, ThesisTrial } from '@market-reps/arena-contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { evaluateCapitalReadiness, hasVerifiedForwardLock } from './capital-readiness.ts';
import { devnetReleaseMessage, verifyDevnetReleaseApproval } from './devnet-release.ts';
import { openEvidenceStore } from './evidence.ts';
import { maxReplayNotionalUsd } from './fill-replay.ts';
import { recordPerp } from './record-perp.ts';
import { createPrivacyRingsProbe, devnetGenesis, privacyProgram } from './privacy-rings.ts';
import { verifiedDevnetSettlement } from './privacy-rehearsal-state.ts';
import { checkPhoenixDevnet } from './phoenix-devnet.ts';
import { loadStrategyLab, parsePerpStrategySpec } from './strategy-evaluation.ts';
import { openTheses } from './thesis-store.ts';

type Params = { id: string };
type ThesisRequest = FastifyRequest<{ Params: Params }>;
const root = '/api/theses';
const commitment = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');

export async function registerTheses(app: FastifyInstance, evidence: ReturnType<typeof openEvidenceStore>) {
  const directory = process.env.V0CAP_THESIS_DIR || fileURLToPath(new URL('../../../.market-reps/theses', import.meta.url));
  const recorded = process.env.MARKET_REPS_LAB_TAPE || fileURLToPath(new URL('../../../.market-reps/strategy/sol-perp-live-01', import.meta.url));
  const defaults = parsePerpStrategySpec(JSON.parse(await readFile(new URL('../perp-strategy-example.json', import.meta.url), 'utf8')));
  const store = openTheses(directory);
  const captures = new Map<string, { controller: AbortController; done: Promise<void> }>();
  const streams = new Set<() => void>();
  const privacyRingsStatus = createPrivacyRingsProbe();
  const releaseReviews = new Map<string, DevnetReleaseTerms>();

  function matchesRelease(thesis: Thesis, reference: Pick<DevnetReleaseTerms, 'trialCommitment' | 'evidenceId' | 'ruleFingerprint'>) {
    const readiness = evaluateCapitalReadiness(thesis, store.completedTrials(thesis));
    const candidate = readiness.variants.find(variant => variant.ruleFingerprint === reference.ruleFingerprint);
    if (thesis.trial?.commitment !== reference.trialCommitment || readiness.evidenceId !== reference.evidenceId || !candidate) return;
    return { candidate, readiness, complete: thesis.trial.status === 'complete' };
  }

  function authorize(request: ThesisRequest, reply: FastifyReply, ownerOnly = false) {
    const access = store.authenticate(request.params.id, request.headers.authorization);
    if (!access) {
      reply.code(401).send({ error: 'A valid thesis key is required.' });
      return;
    }
    if (ownerOnly && access.role !== 'owner') {
      reply.code(403).send({ error: 'The thesis owner must approve this action in v0cap.' });
      return;
    }
    const trial = access.record.thesis.trial;
    if (trial?.status === 'recording' && !captures.has(trial.id) && !evidence.hasForwardCapture(trial.id, Date.now())) {
      trial.status = 'failed';
      trial.error = 'Recording was interrupted before the report was saved.';
      store.update(access.record, trial.error);
    }
    return access;
  }

  app.addHook('preClose', async () => {
    for (const close of streams) close();
    for (const { controller } of captures.values()) controller.abort();
    await Promise.allSettled([...captures.values()].map(capture => capture.done));
  });

  app.post<{ Body: { title?: unknown; notionalUsd?: unknown } }>(root, async (request, reply) => {
    const title = typeof request.body?.title === 'string' ? request.body.title.trim() : '';
    const size = request.body?.notionalUsd;
    if (!title || title.length > 120 || typeof size !== 'number' || !Number.isFinite(size) || size < 0.01 || size > maxReplayNotionalUsd) {
      return reply.code(400).send({ error: 'Enter a thesis title and a valid USD order size.' });
    }
    return reply.code(201).send(store.create(title, size));
  });

  app.get<{ Params: Params }>(root + '/:id', async (request, reply) => authorize(request, reply)?.record.thesis);

  app.get<{ Params: Params }>(root + '/:id/readiness', async (request, reply) => {
    const access = authorize(request, reply);
    if (!access) return;
    const { thesis } = access.record;
    return evaluateCapitalReadiness(thesis, store.completedTrials(thesis), await verifiedDevnetSettlement());
  });

  app.get<{ Params: Params }>(root + '/:id/privacy-rings', async (request, reply) => {
    if (!authorize(request, reply, true)) return;
    const deployment = await privacyRingsStatus();
    const settlement = deployment.status === 'verified' ? await verifiedDevnetSettlement() : undefined;
    return { ...deployment, settlement };
  });

  app.get<{ Params: Params }>(root + '/:id/phoenix-devnet', async (request, reply) => {
    if (authorize(request, reply, true)) return checkPhoenixDevnet();
  });

  type ReleaseInput = Pick<DevnetReleaseTerms, 'trialCommitment' | 'evidenceId' | 'ruleFingerprint' | 'wallet'>;
  app.post<{ Params: Params; Body: ReleaseInput }>(root + '/:id/devnet-release', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    const { trialCommitment, evidenceId, ruleFingerprint, wallet } = request.body ?? {};
    if (typeof wallet !== 'string' || !isAddress(wallet) || ![trialCommitment, evidenceId, ruleFingerprint].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))) {
      return reply.code(400).send({ error: 'Review a locked strategy and select a Solana devnet wallet.' });
    }
    const reference = { trialCommitment, evidenceId, ruleFingerprint };
    const { id } = access.record.thesis;
    if (!matchesRelease(access.record.thesis, reference)) return reply.code(409).send({ error: 'The locked rule or readiness evidence changed.' });
    releaseReviews.delete(id);
    const [destination, settlement] = await Promise.all([checkPhoenixDevnet(wallet), verifiedDevnetSettlement()]);
    const current = store.get(id);
    const gate = current && matchesRelease(current.thesis, reference);
    if (!gate) return reply.code(409).send({ error: 'The locked rule or readiness evidence changed.' });
    const blockers: string[] = [];
    if (!gate.complete || gate.candidate.status !== 'paper-qualified') blockers.push('This frozen variant must clear Capital Readiness.');
    if (destination.status !== 'verified') blockers.push('Phoenix Perps native SOL collateral is unavailable on verified devnet accounts.');
    else if (!destination.trader || destination.accountedLamports === undefined) blockers.push('The wallet needs a verified Phoenix trader account on devnet.');
    if (settlement?.wallet !== wallet) blockers.push('The wallet needs its own verified Privacy Rings devnet settlement receipt.');
    const review: DevnetReleaseReview = { destination, blockers };
    if (blockers.length || !destination.trader) return review;
    const now = Date.now();
    for (const [key, terms] of releaseReviews) if (terms.expiresAt <= now) releaseReviews.delete(key);
    if (releaseReviews.size >= 128 && !releaseReviews.has(id)) return reply.code(429).send({ error: 'Too many pending devnet reviews.' });
    const terms: DevnetReleaseTerms = { nonce: randomUUID(), expiresAt: now + 300_000, thesisId: id, ...reference,
      wallet, policy: gate.readiness.policy, cluster: 'devnet', genesis: devnetGenesis, fundingLamports: 4_000_000,
      phoenixProgram: destination.program, phoenixTrader: destination.trader, ringsProgram: privacyProgram };
    releaseReviews.set(id, terms);
    return { ...review, terms, message: devnetReleaseMessage(terms) };
  });

  app.post<{ Params: Params; Body: { nonce?: string; signature?: string } }>(root + '/:id/devnet-release/approve', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    const { id } = access.record.thesis;
    const terms = releaseReviews.get(id);
    const { nonce, signature } = request.body ?? {};
    if (!terms || terms.nonce !== nonce || typeof signature !== 'string' || !verifyDevnetReleaseApproval(terms, signature)) {
      return reply.code(409).send({ error: 'The wallet approval is missing, expired, or differs from the reviewed terms.' });
    }
    const [destination, settlement] = await Promise.all([checkPhoenixDevnet(terms.wallet), verifiedDevnetSettlement()]);
    const current = store.get(id);
    const gate = current && matchesRelease(current.thesis, terms);
    if (!current || !gate?.complete || gate.candidate.status !== 'paper-qualified' || releaseReviews.get(id) !== terms || Date.now() >= terms.expiresAt ||
      destination.status !== 'verified' || destination.program !== terms.phoenixProgram || destination.trader !== terms.phoenixTrader ||
      destination.accountedLamports === undefined || settlement?.wallet !== terms.wallet) {
      return reply.code(409).send({ error: 'Readiness, wallet settlement, or destination changed. Open a new review.' });
    }
    current.devnetReleaseApproval = { terms, signature, approvedAt: Date.now() };
    store.update(current, 'Wallet approved the exact devnet collateral review.');
    releaseReviews.delete(id);
    return { status: 'wallet-approved', release: 'held', approval: current.devnetReleaseApproval };
  });

  app.post<{ Params: Params; Body: { evidenceId?: string; ruleFingerprint?: string } }>(root + '/:id/funding-review', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    const { thesis } = access.record;
    const readiness = evaluateCapitalReadiness(thesis, store.completedTrials(thesis));
    const candidate = readiness.variants.find(variant => variant.ruleFingerprint === request.body?.ruleFingerprint);
    if (!candidate || request.body?.evidenceId !== readiness.evidenceId) {
      return reply.code(409).send({ error: 'The requested rule or evidence is stale. Refresh Capital Readiness.' });
    }
    if (candidate.status !== 'paper-qualified' || thesis.trial?.status !== 'complete') {
      return reply.code(409).send({ error: 'This locked variant is still building forward evidence.', missing: candidate.checks.filter(check => !check.passed) });
    }
    const funding = evaluateCapitalReadiness(thesis, store.completedTrials(thesis), await verifiedDevnetSettlement());
    return reply.code(409).send({ error: 'Live funding is locked pending the remaining Privacy Rings and Phoenix checks.', missing: funding.fundingBlockers });
  });

  app.post<{ Params: Params }>(root + '/:id/agent', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (access) return store.issueAgent(access.record);
  });

  app.get<{ Params: Params }>(root + '/:id/events', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    const { id } = request.params;
    reply.hijack();
    const stream = reply.raw;
    stream.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    let previous = 0;
    let heartbeat = Date.now();
    function emit() {
      const version = store.get(id)?.thesis.version;
      if (version && version !== previous) {
        previous = version;
        heartbeat = Date.now();
        if (!stream.write('event: thesis\ndata: ' + version + '\n\n')) close();
      } else if (Date.now() - heartbeat >= 15_000) {
        heartbeat = Date.now();
        if (!stream.write(': keepalive\n\n')) close();
      }
    }
    function close() {
      clearInterval(interval);
      clearTimeout(lifetime);
      streams.delete(close);
      stream.end();
    }
    const interval = setInterval(emit, 750);
    const lifetime = setTimeout(close, 60_000);
    stream.once('close', close);
    streams.add(close);
    emit();
  });

  app.post<{ Params: Params; Body: { name?: unknown; rules_json?: unknown } }>(root + '/:id/variants', async (request, reply) => {
    const access = authorize(request, reply);
    if (!access) return;
    const name = typeof request.body?.name === 'string' ? request.body.name.trim() : '';
    const draft = request.body?.rules_json as Partial<LabDraft> | undefined;
    const kind = draft?.kind;
    if (!name || name.length > 80 || !kind || !Object.hasOwn(labSignals, kind) || Object.keys(draft ?? {}).length !== 2) {
      return reply.code(400).send({ error: 'Provide a variant name and a supported rule with a threshold.' });
    }
    const { min, max } = labSignals[kind];
    const threshold = draft?.threshold;
    if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < min || threshold > max) {
      return reply.code(400).send({ error: `The threshold must be between ${min} and ${max}.` });
    }
    const { record } = access;
    const { variants } = record.thesis;
    if (variants.some(variant => variant.draft.kind !== kind && variant.name.toLowerCase() === name.toLowerCase())) {
      return reply.code(409).send({ error: 'Give each rule family a distinct variant name.' });
    }
    const existing = variants.find(variant => variant.draft.kind === kind);
    if (!existing && variants.length >= 5) return reply.code(409).send({ error: 'Remove a proposal in v0cap before adding another rule family.' });
    if (existing?.name === name && existing.draft.threshold === threshold) return record.thesis;
    const proposal = { name, draft: { kind, threshold } };
    record.thesis.variants = existing ? variants.map(variant => variant === existing ? proposal : variant) : [...variants, proposal];
    const previous = existing && existing.draft.threshold !== threshold ? ` Previous threshold ${existing.draft.threshold}${labSignals[kind].unit === '%' ? '%' : ' bps'}.` : '';
    return store.update(record, `${name} ${existing ? 'revised' : 'proposed'}. ${describeLabRule(proposal.draft)}${previous}`);
  });

  app.delete<{ Params: Params & { kind: string } }>(root + '/:id/variants/:kind', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    const { record } = access;
    const removed = record.thesis.variants.find(variant => variant.draft.kind === request.params.kind);
    if (!removed) return record.thesis;
    record.thesis.variants = record.thesis.variants.filter(variant => variant !== removed);
    return store.update(record, `${removed.name} removed from proposals.`);
  });

  app.get<{ Params: Params; Querystring: { symbol?: string; window?: string } }>(root + '/:id/features', async (request, reply) => {
    const access = authorize(request, reply);
    if (!access) return;
    if (request.query.symbol !== 'SOL-PERP' || request.query.window !== 'recorded') {
      return reply.code(400).send({ error: 'Use SOL-PERP with the recorded window.' });
    }
    const spec = { ...defaults, notionalUsd: access.record.thesis.notionalUsd };
    const source = await loadStrategyLab(recorded, spec).catch(() => undefined);
    if (!source) return reply.code(503).send({ error: 'The recorded Phoenix feature tape is unavailable.' });
    return { ...source.features(), availableRules: labSignals };
  });

  app.post<{ Params: Params }>(root + '/:id/replay', async (request, reply) => {
    const access = authorize(request, reply);
    if (!access) return;
    const { id, variants, notionalUsd } = access.record.thesis;
    if (variants.length < 2) return reply.code(409).send({ error: 'Propose at least two variants.' });
    const spec = { ...defaults, notionalUsd };
    const lockedAt = Date.now();
    const source = await loadStrategyLab(recorded, spec).catch(() => undefined);
    if (!source) return reply.code(503).send({ error: 'The recorded Phoenix replay tape is unavailable.' });
    const record = store.get(id);
    if (!record || JSON.stringify(record.thesis.variants) !== JSON.stringify(variants)) {
      return reply.code(409).send({ error: 'Drafts changed during preparation. Review them and replay again.' });
    }
    const hash = commitment({ protocol: 'strategy-lab-replay-v1', tapeId: source.tapeId, spec, variants, lockedAt });
    const report = source.evaluate(variants.map(variant => variant.draft), hash, lockedAt);
    record.thesis.replay = { variants, report };
    store.update(record, `Recorded replay completed with ${report.comparableWindows} comparable windows.`);
    return record.thesis.replay;
  });

  app.post<{ Params: Params; Body: { durationSeconds?: number; reviewedVersion?: number; repeatTrialId?: string } }>(root + '/:id/forward', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    const { record } = access;
    const { thesis } = record;
    const duration = request.body?.durationSeconds ?? 180;
    if (!Number.isSafeInteger(duration) || duration < 60 || duration > 900) {
      return reply.code(400).send({ error: 'Choose a duration from 60 to 900 seconds.' });
    }
    if (request.body?.reviewedVersion !== thesis.version) {
      return reply.code(409).send({ error: 'The thesis changed. Review the latest variants before locking.' });
    }
    const repeatId = request.body?.repeatTrialId;
    const prior = repeatId === undefined ? undefined : thesis.trial;
    if (repeatId !== undefined && (!prior || repeatId !== prior.id || !hasVerifiedForwardLock(prior))) {
      return reply.code(409).send({ error: 'The previously reviewed forward lock could not be verified.' });
    }
    const sourceVariants = prior?.variants ?? thesis.variants;
    if (sourceVariants.length < 2 || thesis.trial?.status === 'recording') {
      return reply.code(409).send({ error: 'A forward lock requires at least two variants and no active trial on this thesis.' });
    }
    const id = randomUUID();
    const lockedAt = Date.now();
    const endsAt = lockedAt + duration * 1_000;
    if (!evidence.claimForwardCapture(id, lockedAt, endsAt + 30_000)) {
      return reply.code(409).send({ error: 'The shared Phoenix recorder is busy. Try again after its current window.' });
    }
    const spec = prior?.execution ? parsePerpStrategySpec(prior.execution) : { ...defaults, notionalUsd: thesis.notionalUsd };
    const variants = sourceVariants.map(({ name, draft }) => {
      const rulePayload = JSON.stringify(labRulePayload(draft));
      return { name, draft: { ...draft }, rulePayload, ruleFingerprint: createHash('sha256').update(rulePayload).digest('hex') };
    });
    const execution = { ...spec, bookMaxAgeMs: 1_000 } as const;
    const trial: ThesisTrial = { id, status: 'recording', lockedAt, endsAt, variants, execution,
      commitment: commitment({ protocol: 'v0cap-forward-v2', execution, variants, id, lockedAt, endsAt }) };
    try {
      if (thesis.previousTrial) store.archive(thesis, thesis.previousTrial);
      if (thesis.trial?.status === 'complete') {
        store.archive(thesis, thesis.trial);
        thesis.previousTrial = thesis.trial;
      }
      thesis.trial = trial;
      store.update(record, `${trial.variants.length} variants locked for a ${duration}s Phoenix forward trial.`);
    } catch (error) {
      evidence.releaseForwardCapture(id);
      throw error;
    }

    const controller = new AbortController();
    const done = (async () => {
      const folder = join(directory, 'tapes', id);
      try {
        await recordPerp(folder, spec, duration, controller.signal, evidence);
        if (controller.signal.aborted) throw new Error('Interrupted capture');
        const source = await loadStrategyLab(folder, spec);
        const report = source.evaluate(trial.variants.map(variant => variant.draft), trial.commitment, trial.lockedAt);
        if (report.startedAt < trial.lockedAt) throw new Error('Capture started before the lock');
        const latest = store.get(thesis.id);
        if (latest?.thesis.trial?.id === id) {
          latest.thesis.trial = { ...trial, status: 'complete', report };
          store.archive(latest.thesis, latest.thesis.trial);
          store.update(latest, `Forward trial completed with ${report.comparableWindows} comparable windows.`);
        }
      } catch (error) {
        request.log.warn({ err: error }, 'Thesis forward trial could not be completed');
        const latest = store.get(thesis.id);
        if (latest?.thesis.trial?.id === id) {
          const message = controller.signal.aborted ? 'Forward recording was interrupted.' : 'Phoenix capture or replay did not complete.';
          latest.thesis.trial = { ...trial, status: 'failed', error: message };
          store.update(latest, message);
        }
      } finally {
        captures.delete(id);
        evidence.releaseForwardCapture(id);
      }
    })();
    captures.set(id, { controller, done });
    return reply.code(202).send(thesis);
  });
}
