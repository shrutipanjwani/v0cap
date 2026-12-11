import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAddress } from '@solana/kit';
import { crossVenueBasisMetric, describeLabRule, labMetricCatalogVersion, labMetrics, labRulePayload, labSignals, labVariantRef, researchStarters } from '@market-reps/arena-contract';
import type { DevnetReleaseReview, DevnetReleaseTerms, DevnetSettlementReceipt, FundedRound, LabDraft, LabMetricQuery, PrivateRounds, SelectedSkip, SkipSelection, Thesis, ThesisTrial } from '@market-reps/arena-contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { evaluateCapitalReadiness, hasVerifiedForwardLock, isVerifiedPrivateRound } from './capital-readiness.ts';
import { devnetReleaseMessage, verifyDevnetReleaseApproval } from './devnet-release.ts';
import { openEvidenceStore } from './evidence.ts';
import { maxReplayNotionalUsd } from './fill-replay.ts';
import { FundingHistoryPending, reconcileFundedRound } from './funded-round.ts';
import { parseLabDraft, parseMetricQueries } from './lab-authoring.ts';
import { recordPerp } from './record-perp.ts';
import { createPrivacyRingsProbe, devnetGenesis, privacyProgram } from './privacy-rings.ts';
import { verifiedDevnetSettlement } from './privacy-rehearsal-state.ts';
import { checkPhoenixDevnet } from './phoenix-devnet.ts';
import { loadStrategyLab, parsePerpStrategySpec } from './strategy-evaluation.ts';
import { openTheses } from './thesis-store.ts';
import { handleThesisMcp, thesisMcpProtocols } from './thesis-mcp-protocol.ts';

type Params = { id: string };
type ThesisRequest = FastifyRequest<{ Params: Params }>;
const root = '/api/theses';
const commitment = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const arenaOrigin = new URL(process.env.V0CAP_ARENA_ORIGIN || 'https://v0cap.trade').origin;

function evidenceOrigin(origin: string | undefined) {
  if (!origin) return arenaOrigin;
  const url = URL.parse(origin);
  if (url?.origin === origin && (origin === arenaOrigin || origin === 'https://www.v0cap.trade' ||
      ((url.protocol === 'http:' || url.protocol === 'https:') && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) return origin;
  return arenaOrigin;
}

function skipLink(origin: string, id: string) {
  return new URL('/workspace?skip=' + id + '#saved-thesis', origin).href;
}

export async function registerTheses(app: FastifyInstance, evidence: ReturnType<typeof openEvidenceStore>) {
  const directory = process.env.V0CAP_THESIS_DIR || fileURLToPath(new URL('../../../.market-reps/theses', import.meta.url));
  const recorded = process.env.MARKET_REPS_LAB_TAPE || fileURLToPath(new URL('../../../.market-reps/strategy/sol-perp-live-01', import.meta.url));
  const defaults = parsePerpStrategySpec(JSON.parse(await readFile(new URL('../perp-strategy-example.json', import.meta.url), 'utf8')));
  const store = openTheses(directory);
  const captures = new Map<string, { controller: AbortController; done: Promise<void> }>();
  const streams = new Set<() => void>();
  const privacyRingsStatus = createPrivacyRingsProbe();
  const releaseReviews = new Map<string, DevnetReleaseTerms>();
  const accounting = new Map<string, Promise<FundedRound>>();

  function assessReadiness(thesis: Thesis, settlement?: DevnetSettlementReceipt) {
    return evaluateCapitalReadiness(thesis, store.completedTrials(thesis), settlement, trial => store.fundedRound(thesis.id, trial));
  }

  function researchTape(thesis: Thesis, roundId: unknown) {
    if (roundId === undefined) return recorded;
    const round = store.completedTrials(thesis).find(trial => trial.id === roundId && isVerifiedPrivateRound(trial));
    return round && join(directory, 'tapes', round.id);
  }

  function matchesRelease(thesis: Thesis, reference: Pick<DevnetReleaseTerms, 'trialCommitment' | 'evidenceId' | 'ruleFingerprint'>) {
    const readiness = assessReadiness(thesis);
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

  app.post<{ Body: { title?: unknown; notionalUsd?: unknown; starterId?: unknown } }>(root, async (request, reply) => {
    const title = typeof request.body?.title === 'string' ? request.body.title.trim() : '';
    const size = request.body?.notionalUsd;
    if (!title || title.length > 120 || typeof size !== 'number' || !Number.isFinite(size) || size < 0.01 || size > maxReplayNotionalUsd) {
      return reply.code(400).send({ error: 'Enter a thesis title and a valid USD order size.' });
    }
    const selected = researchStarters.find(starter => starter.id === request.body?.starterId);
    if (request.body?.starterId !== undefined && (!selected || selected.question !== title)) {
      return reply.code(400).send({ error: 'Select a supported starting question or start from your own idea.' });
    }
    return reply.code(201).send(store.create(title, size, selected?.variants));
  });

  app.get<{ Params: Params }>(root + '/:id', async (request, reply) => authorize(request, reply)?.record.thesis);

  app.get<{ Params: Params }>(root + '/:id/readiness', async (request, reply) => {
    const access = authorize(request, reply);
    if (!access) return;
    const { thesis } = access.record;
    const settlement = await verifiedDevnetSettlement();
    const readiness = assessReadiness(thesis, settlement);
    if (access.role === 'agent') delete readiness.devnetSettlement;
    return readiness;
  });

  const roundsFor = (thesis: Thesis) => store.completedTrials(thesis)
    .filter(isVerifiedPrivateRound).sort((left, right) => right.lockedAt - left.lockedAt);

  app.post<{ Params: Params; Body: SkipSelection }>(root + '/:id/selected-evidence', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['commitment', 'windowStartAt', 'variantRef'], properties: {
      commitment: { type: 'string', pattern: '^[a-f0-9]{64}$' },
      windowStartAt: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
      variantRef: { type: 'string', pattern: '^(?:draft:)?[a-z][a-z0-9-]{0,39}$' },
      roundId: { type: 'string', pattern: '^[a-f0-9-]{36}$' },
    } } },
  }, async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    const { record } = access;
    const { roundId, commitment: selectedCommitment, windowStartAt, variantRef } = request.body;
    const evidence = roundId === undefined ? record.thesis.replay : roundsFor(record.thesis).find(round => round.id === roundId);
    if (evidence?.report?.commitment !== selectedCommitment) {
      return reply.code(409).send({ error: 'This replay changed. Open the current evidence and select the skip again.' });
    }
    const { report, variants } = evidence;
    const selectedWindow = report.windows.find(window => window.startAt === windowStartAt);
    const variant = variants.find(item => labVariantRef(item.draft) === variantRef);
    const decision = selectedWindow?.decisions.find(item => labVariantRef(item) === variantRef);
    if (!selectedWindow || !variant || decision?.result !== 'flat') return reply.code(404).send({ error: 'Select a recorded skipped entry.' });
    const payload: Omit<SelectedSkip, 'id'> = { market: report.market, tapeId: report.tapeId, commitment: report.commitment,
      ...(roundId && { roundId }), bookMaxAgeMs: report.bookMaxAgeMs,
      window: { startAt: selectedWindow.startAt, endAt: selectedWindow.startAt + report.windowMs,
        observations: selectedWindow.observations, comparable: selectedWindow.comparable },
      variant: { reference: variantRef, name: variant.name, rule: describeLabRule(variant.draft),
        ...('ruleFingerprint' in variant && { ruleFingerprint: variant.ruleFingerprint as string | undefined }) },
      reason: decision.reason, conditionEvidence: decision.conditionEvidence ?? null };
    const origin = evidenceOrigin(request.headers.origin);
    const skip = store.selectSkip(record, payload, origin);
    if (!skip) return reply.code(409).send({ error: 'Connect your agent or renew its key, then select the skip again.' });
    return { evidence: skip, url: skipLink(origin, skip.id), expiresAt: record.agent!.expiresAt };
  });

  app.get<{ Params: Params }>(root + '/:id/selected-evidence', async (request, reply) => {
    const access = authorize(request, reply);
    if (!access) return;
    const agent = access.record.agent;
    const selection = agent && agent.expiresAt > Date.now() ? agent.selection : undefined;
    const evidence = selection && store.selectedSkip(access.record.thesis.id, selection.id);
    if (!selection || !evidence) return reply.code(404).send({ error: 'Select Ask why on a skipped entry in this thesis first.' });
    return { evidence, url: skipLink(selection.origin, evidence.id), expiresAt: agent!.expiresAt };
  });

  app.get<{ Params: Params & { selectionId: string } }>(root + '/:id/selected-evidence/:selectionId', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    const evidence = store.selectedSkip(access.record.thesis.id, request.params.selectionId);
    if (!evidence) return reply.code(404).send({ error: 'This evidence link is unavailable for your saved thesis.' });
    return evidence;
  });

  app.delete<{ Params: Params & { selectionId: string } }>(root + '/:id/selected-evidence/:selectionId', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    return { cleared: store.clearSelectedSkip(access.record, request.params.selectionId) };
  });

  app.get<{ Params: Params; Querystring: { round?: string } }>(root + '/:id/rounds', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    const { thesis, reviewedRoundId } = access.record;
    const rounds = roundsFor(thesis);
    const latest = rounds[0];
    const round = request.query.round ? rounds.find(item => item.id === request.query.round) : latest;
    if (!round && request.query.round) return reply.code(404).send({ error: 'This private round is unavailable.' });
    const earlier = round ? rounds.filter(item => item.endsAt <= round.lockedAt && item.report.tapeId !== round.report.tapeId) : [];
    const baseline = (round === latest ? earlier.find(item => item.id === reviewedRoundId) : undefined) ?? earlier[0];
    return { version: thesis.version, latestId: latest?.id, reviewedId: reviewedRoundId, round, baseline,
      funded: round && store.fundedRound(thesis.id, round), baselineFunded: baseline && store.fundedRound(thesis.id, baseline),
      history: rounds.map(item => ({ id: item.id, lockedAt: item.lockedAt, comparableWindows: item.report.comparableWindows })) } satisfies PrivateRounds;
  });

  app.post<{ Params: Params; Body: { roundId?: string } }>(root + '/:id/rounds/funding', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    const { thesis } = access.record;
    const round = roundsFor(thesis).find(item => item.id === request.body?.roundId);
    if (!round) return reply.code(404).send({ error: 'This completed private round is unavailable.' });
    const existing = store.fundedRound(thesis.id, round);
    if (existing) return existing;
    const key = thesis.id + ':' + round.id;
    let run = accounting.get(key);
    if (!run) {
      run = reconcileFundedRound(join(directory, 'tapes', round.id), round).then(result => {
        const latest = store.get(thesis.id);
        if (!latest) throw new Error('The thesis no longer exists.');
        const saved = store.fundedRound(thesis.id, round);
        if (saved) return saved;
        if (store.saveFundedRound(thesis.id, round, result)) {
          store.update(latest, 'Phoenix funding reconciled against every variant in the locked round.');
        }
        return result.evidence;
      }).finally(() => accounting.delete(key));
      accounting.set(key, run);
    }
    try { return await run; }
    catch (error) {
      if (error instanceof FundingHistoryPending) return reply.code(409).send({ error: error.message });
      request.log.warn({ err: error }, 'Phoenix funding reconciliation failed');
      return reply.code(503).send({ error: 'Phoenix funding or the archived tape could not be verified. The capital gate is still locked.' });
    }
  });

  app.post<{ Params: Params; Body: { roundId?: string } }>(root + '/:id/rounds/review', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    const latest = roundsFor(access.record.thesis)[0];
    if (!latest || latest.id !== request.body?.roundId) {
      return reply.code(409).send({ error: 'The latest private round changed. Reopen it before marking it reviewed.' });
    }
    store.reviewRound(access.record, latest.id);
    return { reviewedId: latest.id };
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
    const readiness = assessReadiness(thesis);
    const candidate = readiness.variants.find(variant => variant.ruleFingerprint === request.body?.ruleFingerprint);
    if (!candidate || request.body?.evidenceId !== readiness.evidenceId) {
      return reply.code(409).send({ error: 'The requested rule or evidence is stale. Refresh Capital Readiness.' });
    }
    if (candidate.status !== 'paper-qualified' || thesis.trial?.status !== 'complete') {
      return reply.code(409).send({ error: 'This locked variant is still building forward evidence.', missing: candidate.checks.filter(check => !check.passed) });
    }
    const funding = assessReadiness(thesis, await verifiedDevnetSettlement());
    return reply.code(409).send({ error: 'Live funding is locked pending the remaining Privacy Rings and Phoenix checks.', missing: funding.fundingBlockers });
  });

  app.post<{ Params: Params }>(root + '/:id/agent', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (access) return store.issueAgent(access.record);
  });

  app.delete<{ Params: Params }>(root + '/:id/agent', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    store.revokeAgent(access.record);
    return { revoked: true };
  });

  app.route<{ Params: Params; Body: unknown }>({
    method: ['GET', 'POST', 'DELETE'],
    url: root + '/:id/mcp',
    async handler(request, reply) {
      if (request.headers.origin !== undefined) return reply.code(403).send({ error: 'Use an MCP client with a thesis key.' });
      const access = authorize(request, reply);
      if (!access) return;
      if (access.role !== 'agent') return reply.code(403).send({ error: 'A scoped agent key is required.' });
      if (request.method !== 'POST') return reply.header('Allow', 'POST').code(405).send();
      const protocol = request.headers['mcp-protocol-version'];
      if (protocol !== undefined && (typeof protocol !== 'string' || !thesisMcpProtocols.includes(protocol))) {
        return reply.code(400).send({ error: 'Unsupported MCP protocol version.' });
      }
      const accept = request.headers.accept?.split(',').map(value => value.split(';')[0].trim().toLowerCase());
      if (!accept?.includes('application/json') || !accept.includes('text/event-stream')) {
        return reply.code(406).send({ error: 'Accept application/json and text/event-stream for MCP.' });
      }
      const result = await handleThesisMcp(request.body, async <T>(path = '', body?: unknown) => {
        const response = await app.inject({ method: body === undefined ? 'GET' : 'POST', url: root + '/' + access.record.thesis.id + path,
          headers: { authorization: request.headers.authorization, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          payload: body === undefined ? undefined : JSON.stringify(body) });
        const data = response.json();
        if (response.statusCode >= 400) throw new Error(data.error || 'v0cap rejected the request.');
        return data as T;
      });
      return result ?? reply.code(202).send();
    },
  });

  app.get<{ Params: Params }>(root + '/:id/events', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    const { id } = request.params;
    reply.hijack();
    const stream = reply.raw;
    stream.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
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

  app.post<{ Params: Params; Body: { name?: unknown; rules_json?: unknown; hypothesis?: unknown } }>(root + '/:id/variants', async (request, reply) => {
    const access = authorize(request, reply);
    if (!access) return;
    const name = typeof request.body?.name === 'string' ? request.body.name.trim() : '';
    const rawHypothesis = request.body?.hypothesis;
    const hypothesis = typeof rawHypothesis === 'string' ? rawHypothesis.trim() : undefined;
    if (!name || name.length > 80 || (rawHypothesis !== undefined && (!hypothesis || hypothesis.length > 240))) {
      return reply.code(400).send({ error: 'Provide a variant name and, optionally, a hypothesis of up to 240 characters.' });
    }
    let draft: LabDraft;
    try { draft = parseLabDraft(request.body?.rules_json); }
    catch (cause) {
      return reply.code(400).send({ error: cause instanceof Error ? cause.message : 'Invalid strategy rule.' });
    }
    const { record } = access;
    const { variants } = record.thesis;
    const reference = labVariantRef(draft);
    const existing = variants.find(variant => labVariantRef(variant.draft) === reference);
    const payload = JSON.stringify(labRulePayload(draft));
    if (variants.some(variant => variant !== existing && variant.name.toLowerCase() === name.toLowerCase())) {
      return reply.code(409).send({ error: 'Give each variant a distinct name.' });
    }
    if (variants.some(variant => variant !== existing && JSON.stringify(labRulePayload(variant.draft)) === payload)) {
      return reply.code(409).send({ error: 'These exact rules are already in the thesis.' });
    }
    if (!existing && variants.length >= 5) return reply.code(409).send({ error: 'Remove a proposal in v0cap before adding another variant.' });
    if (existing?.name === name && existing.hypothesis === hypothesis && JSON.stringify(labRulePayload(existing.draft)) === payload) return record.thesis;
    const proposal = { name, draft, ...(hypothesis && { hypothesis }) };
    record.thesis.variants = existing ? variants.map(variant => variant === existing ? proposal : variant) : [...variants, proposal];
    return store.update(record, `${name} ${existing ? 'revised' : 'proposed'}. ${describeLabRule(proposal.draft)}`);
  });

  app.delete<{ Params: Params & { reference: string } }>(root + '/:id/variants/:reference', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    const { record } = access;
    const removed = record.thesis.variants.find(variant => labVariantRef(variant.draft) === request.params.reference);
    if (!removed) return record.thesis;
    record.thesis.variants = record.thesis.variants.filter(variant => variant !== removed);
    return store.update(record, `${removed.name} removed from proposals.`);
  });

  app.get<{ Params: Params; Querystring: { symbol?: string; window?: string; roundId?: string } }>(root + '/:id/features', async (request, reply) => {
    const access = authorize(request, reply);
    if (!access) return;
    if (request.query.symbol !== 'SOL-PERP' || request.query.window !== 'recorded') {
      return reply.code(400).send({ error: 'Use SOL-PERP with the recorded window.' });
    }
    const spec = { ...defaults, notionalUsd: access.record.thesis.notionalUsd };
    const tape = researchTape(access.record.thesis, request.query.roundId);
    if (!tape) return reply.code(404).send({ error: 'This completed round is unavailable for research.' });
    const source = await loadStrategyLab(tape, spec).catch(() => undefined);
    if (!source) return reply.code(503).send({ error: 'The recorded Phoenix feature tape is unavailable.' });
    return { ...source.features(), availableRules: labSignals, metricCatalog: { version: labMetricCatalogVersion, metrics: labMetrics } };
  });

  app.post<{ Params: Params; Body: { queries?: unknown; roundId?: string } }>(root + '/:id/metric-inspections', async (request, reply) => {
    const access = authorize(request, reply);
    if (!access) return;
    let queries: LabMetricQuery[];
    try { queries = parseMetricQueries(request.body?.queries); }
    catch (cause) {
      return reply.code(400).send({ error: cause instanceof Error ? cause.message : 'Invalid metric inspection.' });
    }
    const tape = researchTape(access.record.thesis, request.body.roundId);
    if (!tape) return reply.code(404).send({ error: 'This completed round is unavailable for research.' });
    const source = await loadStrategyLab(tape, { ...defaults, notionalUsd: access.record.thesis.notionalUsd }).catch(() => undefined);
    if (!source) return reply.code(503).send({ error: 'The recorded Phoenix feature tape is unavailable.' });
    return source.inspectMetrics(queries);
  });

  app.post<{ Params: Params; Body: { roundId?: string } }>(root + '/:id/replay', async (request, reply) => {
    const access = authorize(request, reply);
    if (!access) return;
    const { variants, notionalUsd } = access.record.thesis;
    if (variants.length < 2) return reply.code(409).send({ error: 'Propose at least two variants.' });
    const spec = { ...defaults, notionalUsd };
    const lockedAt = Date.now();
    const tape = researchTape(access.record.thesis, request.body?.roundId);
    if (!tape) return reply.code(404).send({ error: 'This completed round is unavailable for research.' });
    const source = await loadStrategyLab(tape, spec).catch(() => undefined);
    if (!source) return reply.code(503).send({ error: 'The recorded Phoenix replay tape is unavailable.' });
    const currentAccess = authorize(request, reply);
    if (!currentAccess) return;
    const { record } = currentAccess;
    if (JSON.stringify(record.thesis.variants) !== JSON.stringify(variants)) {
      return reply.code(409).send({ error: 'Drafts changed during preparation. Review them and replay again.' });
    }
    const hash = commitment({ protocol: 'strategy-lab-replay-v1', tapeId: source.tapeId, spec, variants, lockedAt });
    const report = source.evaluate(variants.map(variant => variant.draft), hash, lockedAt);
    record.thesis.replay = { variants, report };
    store.update(record, `Recorded replay completed with ${report.comparableWindows} comparable windows.`);
    return record.thesis.replay;
  });

  app.post<{ Params: Params; Body: { durationSeconds?: number; reviewedVersion?: number; repeatTrialId?: string; includeCoinGecko?: boolean } }>(root + '/:id/forward', async (request, reply) => {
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
    if (request.body?.includeCoinGecko !== undefined && typeof request.body.includeCoinGecko !== 'boolean') {
      return reply.code(400).send({ error: 'includeCoinGecko must be a boolean.' });
    }
    const needsCoinGecko = sourceVariants.some(variant => variant.draft.conditions?.some(rule => rule.metric === crossVenueBasisMetric));
    if (needsCoinGecko && request.body?.includeCoinGecko === false) {
      return reply.code(400).send({ error: 'The cross-venue basis rule requires a shared CoinGecko snapshot.' });
    }
    const includeCoinGecko = request.body?.includeCoinGecko ?? (needsCoinGecko || !sourceVariants.some(variant =>
      variant.draft.conditions?.some(rule => rule.metric === 'realized_volatility_bps' || rule.metric === 'mark_to_index_basis_bps')));
    const id = randomUUID();
    const lockedAt = Date.now();
    const endsAt = lockedAt + duration * 1_000;
    if (!evidence.claimForwardCapture(id, lockedAt, endsAt + 30_000)) {
      return reply.code(409).send({ error: 'The shared Phoenix recorder is busy. Try again after its current window.' });
    }
    const spec = prior?.execution ? parsePerpStrategySpec(prior.execution) : { ...defaults, notionalUsd: thesis.notionalUsd };
    const variants = sourceVariants.map(({ name, draft, hypothesis }) => {
      const rulePayload = JSON.stringify(labRulePayload(draft));
      return { name, draft, ...(hypothesis && { hypothesis }), rulePayload, ruleFingerprint: createHash('sha256').update(rulePayload).digest('hex') };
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
        await recordPerp(folder, spec, duration, controller.signal, evidence, undefined, includeCoinGecko);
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
