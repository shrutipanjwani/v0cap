import { branchPlan } from './paper-workspace.ts';
import {solBasisPreset,solBasisVariants,solBasisHoldMs,relativeBasisPreset,relativeBasisVariants,twoSidedBasisPreset,twoSidedBasisVariants} from './sol-basis-experiment.ts';
import {solMarketDisplay} from './sol-market-display.ts';
import {parseBtcExperiment,type BtcExperiment} from '@market-reps/arena-contract';
import { replayCatalogRule } from './catalog-replays.ts';
import { officialStrategies, libraryStrategies,  type CatalogScore } from '@market-reps/arena-contract';
import { sharedDecisions } from './discovery-decisions.ts';
import { dispersionReplay } from './dispersion-replay.ts';
import { createHash, randomUUID } from 'node:crypto';
import { access as fileAccess, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAddress } from '@solana/kit';
import { fetchPhoenixMarketRules } from '@market-reps/execution/phoenix/tape';
import { dispersionDemo, dispersionVariants, type DispersionExperiment, agentHosts, isArenaMarket, crossVenueBasisMetric, describeLabRule, labMetricCatalogVersion, labMetrics, labRulePayload, labSignals, labVariantRef, marketBase, marketResearchStarters } from '@market-reps/arena-contract';
import type { ArenaFork, ArenaMarket, DevnetReleaseReview, DevnetReleaseTerms, DevnetSettlementReceipt, LabDraft, LabMetricQuery, PaperCampaignLock, PrivateRounds, SelectedSkip, SkipSelection, Thesis, ThesisTrial } from '@market-reps/arena-contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { evaluateCapitalReadiness, hasVerifiedForwardLock, isVerifiedPrivateRound } from './capital-readiness.ts';
import { devnetReleaseMessage, verifyDevnetReleaseApproval } from './devnet-release.ts';
import { createDevnetWalletChallenge, devnetWalletMessage, verifyWalletMessage } from './devnet-wallet.ts';
import { openEvidenceStore } from './evidence.ts';
import { maxReplayNotionalUsd } from './fill-replay.ts';
import { exitTailMs, forwardRoundCommitment } from './forward-protocol.ts';
import { FundingHistoryPending } from './funded-round.ts';
import { openFundingReconciliation } from './funding-reconciliation.ts';
import { parseLabDraft, parseMetricQueries } from './lab-authoring.ts';
import { finishCampaignRun, lockPaperCampaign, reviewPaperCampaign, schedulePaperCampaigns } from './paper-campaign.ts';
import { createPaperRunLedger } from './paper-run-ledger.ts';
import { phoenixCatalog } from './phoenix-catalog.ts';
import { tracePaperDecision } from './paper-decision-trace.ts';
import { recordPerp } from './record-perp.ts';
import { createPrivacyRingsProbe, devnetGenesis, privacyProgram } from './privacy-rings.ts';
import { verifiedDevnetSettlement } from './privacy-rehearsal-state.ts';
import { releaseLamports } from './collateral-vault.ts';
import { checkPhoenixDevnet } from './phoenix-devnet.ts';
import { compareSolExecution } from './sol-execution-study.ts';
import { loadStrategyLab, parsePerpStrategySpec } from './strategy-evaluation.ts';
import { workspaceIdentity } from './workspace-identity.ts';
import { document as promotionMessage } from '@market-reps/execution';
import { openSolArena } from './sol-arena.ts';
import type { PromotionTerms } from './sol-arena.ts';
import { captureSolSession } from './sol-paper.ts';
import { freezeVariants } from './frozen-variants.ts';
import { breakoutPairPreset } from './sol-cohort-signals.ts';
import { openContinuousPaper, type MarketFeed } from './continuous-paper.ts';
import { terminalData } from './terminal-data.ts';
import { registerTerminalStream } from './terminal-stream.ts';
import { phoenixContinuousFeed } from './continuous-feed.ts';
import { registerPublicSimulationFeed } from './public-simulation-feed.ts';
import { listArenaSimulations, publicSimulationSnapshot } from './simulation-board.ts';
import { openTheses } from './thesis-store.ts';
import { marketQuotePreview } from './market-quote-preview.ts';
import { handleThesisMcp, thesisMcpProtocols } from './thesis-mcp-protocol.ts';

type Params = { id: string };
type ThesisRequest = FastifyRequest<{ Params: Params }>;
type StoredThesis = NonNullable<ReturnType<ReturnType<typeof openTheses>['get']>>;
type ForwardSettings = Pick<PaperCampaignLock, 'durationSeconds' | 'variants' | 'execution' | 'includeCoinGecko'>;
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

function skipLink(origin: string, id: string, market?: ArenaMarket) {
  return new URL('/workspace?skip=' + id + (market && market !== 'SOL-PERP' ? '&market=' + encodeURIComponent(market) : '') + '#saved-thesis', origin).href;
}

const usesCoinGecko = (variants: Thesis['variants']) => variants.some(variant =>
  variant.draft.conditions?.some(rule => rule.metric === crossVenueBasisMetric || rule.metric === 'cross_venue_price_dispersion_bps' || rule.metric === 'relative_perp_premium_bps' || rule.metric === 'phoenix_discount_to_venue_median_bps'));

export async function registerTheses(app: FastifyInstance, evidence: ReturnType<typeof openEvidenceStore>,
  readWalletSettlement = verifiedDevnetSettlement, captureFrozen = captureSolSession, feed?: MarketFeed) {
  const directory = process.env.V0CAP_THESIS_DIR || fileURLToPath(new URL('../../../.market-reps/theses', import.meta.url));
  const recorded = process.env.MARKET_REPS_LAB_TAPE || fileURLToPath(new URL('../../../.market-reps/strategy/sol-perp-live-01', import.meta.url));
  const recordedBtc = process.env.MARKET_REPS_BTC_LAB_TAPE || fileURLToPath(new URL('../../../.market-reps/strategy/btc-perp-live-01', import.meta.url));
  const defaults = parsePerpStrategySpec(JSON.parse(await readFile(new URL('../perp-strategy-example.json', import.meta.url), 'utf8')));
  function sharedTape(market: ArenaMarket) {
    if (market === 'SOL-PERP') return recorded;
    if (market === 'BTC-PERP') return recordedBtc;
    if (process.env.V0CAP_SHARED_TAPE_DIR) return join(process.env.V0CAP_SHARED_TAPE_DIR, market);
  }
  const catalog = phoenixCatalog(async market => {
    const folder = sharedTape(market);
    if (!folder) return false;
    try { await loadStrategyLab(folder, defaults, undefined, market); return true; }
    catch { return false; }
  });
  app.get('/api/phoenix/markets', async (_request, reply) => {
    try { return await catalog(); }
    catch { return reply.code(503).send({ error: 'Phoenix market catalog is temporarily unavailable. Retry shortly.' }); }
  });
  app.get<{ Params: { market: string } }>('/api/phoenix/markets/:market/paper-quote', async ({ params }, reply) => {
    if (!isArenaMarket(params.market)) return reply.code(400).send({ error: 'Choose a Phoenix perpetual market.' });
    reply.header('Cache-Control', 'no-store');
    try { return await marketQuotePreview(marketBase(params.market)); }
    catch (error) {
      return reply.code(422).send({ error: error instanceof Error && error.name !== 'TimeoutError' && error.message !== 'fetch failed'
        ? error.message : 'Phoenix did not return a fresh market preview. Try again.' });
    }
  });
  const store = openTheses(directory);
  const identity = workspaceIdentity(app,directory,store);
  const replayRoutes = new Set(['/api/arena/btc-replay','/api/arena/dispersion-replay','/api/arena/catalog/:strategy/replay',
    '/api/paper/strategy-run','/api/paper/compare-execution','/api/lab/lock','/api/lab/replay','/api/execution-replay']);
  app.addHook('preHandler', async (request,reply) => {
    if (!replayRoutes.has(request.routeOptions.url ?? '')) return;
    reply.header('Cache-Control','private, no-store');
    if (!identity.account(request)) return reply.code(401).send({error:'Sign in to run a paper replay.'});
  });
  const catalogScores:Record<string,CatalogScore> = JSON.parse(await readFile(new URL('../fixtures/catalog-results.json',import.meta.url),'utf8'));
  app.get('/api/arena/catalog', async () => libraryStrategies.map(s=>({...s,score:catalogScores[s.id]})));
  app.post<{Params:{strategy:string};Body:{threshold?:number;control?:boolean;holdout?:boolean}}>('/api/arena/catalog/:strategy/replay',async(request,reply)=>{
    const rule=officialStrategies.find(s=>s.id===request.params.strategy);
    if (!rule) return reply.code(404).send({error:'Unknown catalog strategy.'});
    const threshold=request.body?.threshold ?? rule.draft.threshold;
    if (!Number.isFinite(threshold) || threshold<labSignals[rule.draft.kind].min || threshold>labSignals[rule.draft.kind].max)
      return reply.code(400).send({error:'Threshold is outside the supported range.'});
    const holdout=request.body?.holdout===true;
    const score=holdout?catalogScores[rule.id].holdout:catalogScores[rule.id];
    if (!score) return reply.code(404).send({error:'No holdout recording for this strategy.'});
    const result=await replayCatalogRule(rule,threshold,request.body?.control===true,holdout);
    if(result.tapeId!==score.tapeId) return reply.code(409).send({error:'The catalog tape has changed.'});
    return result;
  });
  const invitations = process.env.V0CAP_INVITED_OWNERS;
  if (invitations !== undefined) {
    const invited = new Set(invitations.split(',').map(key => key.trim()).filter(Boolean));
    const restricted = new Set([root, root+'/:id/continuous/:run/branch', '/api/agent-connections/:id/approve', '/api/paper/strategy-run',
      '/api/paper/compare-execution', '/api/lab/lock', '/api/lab/replay']);
    app.addHook('preHandler', async (request, reply) => {
      if (request.method !== 'POST' || !restricted.has(request.routeOptions.url ?? '')) return;
      const user = identity.account(request);
      if (!user || !user.keys.some(key => invited.has(key)))
        return reply.code(403).send({error:'Sign in with an invited staging account.'});
    });
  }
  function parseExperiment(input: DispersionExperiment | BtcExperiment) {
    if(input?.market==='BTC-PERP')return parseBtcExperiment(input,maxReplayNotionalUsd);
    if (!input || input.market !== 'SOL-PERP' || !Number.isFinite(input.notionalUsd) ||
        input.notionalUsd < 0.01 || input.notionalUsd > maxReplayNotionalUsd || !Array.isArray(input.limitsBps) ||
        input.limitsBps.length < 2 || input.limitsBps.length > 6 || new Set(input.limitsBps).size !== input.limitsBps.length)
      throw Object.assign(Error('Choose SOL-PERP, a valid paper size and two to six distinct dispersion limits, original first.'), {statusCode:400});
    try { dispersionVariants(input.limitsBps).forEach(v => parseLabDraft(v.draft)); }
    catch { throw Object.assign(Error('Invalid dispersion threshold.'), {statusCode:400}); }
    return {market:input.market, notionalUsd:input.notionalUsd, limitsBps:input.limitsBps};
  }

  let defaultReplay: ReturnType<typeof dispersionReplay> | undefined;
  app.get<{Querystring:{limits?:string}}>('/api/arena/dispersion-replay',async(request,reply)=>{
    const limitsBps = request.query.limits === undefined ? dispersionDemo.limitsBps : request.query.limits.split(',').map(v => v.trim() ? Number(v) : NaN);
    const plan = parseExperiment({...dispersionDemo,limitsBps}) as DispersionExperiment;
    if (JSON.stringify(limitsBps) === JSON.stringify(dispersionDemo.limitsBps)) return defaultReplay ??= dispersionReplay(plan,defaults);
    return reply.send(dispersionReplay(plan,defaults));
  });

  app.post<{Body:BtcExperiment}>('/api/arena/btc-replay',async(request)=>{
    return continuous.btcReplay(parseBtcExperiment(request.body,maxReplayNotionalUsd));
  });

  async function launchExperiment(thesisId: string, key: string, plan: DispersionExperiment|BtcExperiment, recheck: () => boolean) {
    const record = store.get(thesisId)!;
    if (record.thesis.market !== plan.market || record.thesis.notionalUsd !== plan.notionalUsd)
      throw Object.assign(Error('This experiment needs a grant for its market and paper size.'), {statusCode:409});
    if(plan.market==='BTC-PERP'){
      const {plan:frozen,digests}=continuous.freezeBtc(plan);
      function receipt(runId:string){
        const run=continuous.latest(thesisId,runId)!;
        if(JSON.stringify(run.strategyDigests)!==JSON.stringify(digests))
          throw Object.assign(Error('This request ID belongs to a different experiment.'),{statusCode:409});
        return {thesisId,runId,status:run.status,strategyDigests:digests,arenaPath:'/arena?workspace='+thesisId+'&run='+runId};
      }
      const previous=continuous.requested(thesisId,key);
      if(previous)return receipt(previous);
      const blocked=await recordingBlocker(plan.market,[]);
      if(blocked)throw Object.assign(Error(blocked),{statusCode:409});
      const marketRules=await fetchPhoenixMarketRules('BTC').catch(()=>undefined);
      if(!marketRules)throw Object.assign(Error('Fresh BTC market rules are unavailable.'),{statusCode:503});
      if(!recheck())throw Object.assign(Error('Paper approval expired. Reconnect your agent.'),{statusCode:403});
      return receipt(continuous.start(thesisId,{...defaults,market:plan.market,marketRules,notionalUsd:plan.notionalUsd,bookMaxAgeMs:1000},[],false,record.connection,key,frozen));
    }
    const variants = freezeVariants(dispersionVariants(plan.limitsBps).map(v => ({...v,agent:record.connection})), plan.market);
    function receipt(runId: string) {
      const run = continuous.latest(thesisId,runId)!;
      if (JSON.stringify(run.strategies?.map(v=>v.draft)) !== JSON.stringify(variants.map(v=>v.draft)))
        throw Object.assign(Error('This request ID belongs to a different experiment.'), {statusCode:409});
      return {thesisId, runId, status:run.status, arenaPath:'/arena?workspace='+thesisId+'&run='+runId};
    }
    const prior = continuous.requested(thesisId,key);
    if (prior) return receipt(prior);
    const blocked = await recordingBlocker(plan.market,variants);
    if (blocked) throw Object.assign(Error(blocked),{statusCode:409});
    const marketRules = await fetchPhoenixMarketRules('SOL').catch(()=>undefined);
    if (!marketRules) throw Object.assign(Error('Fresh Phoenix market rules are unavailable.'),{statusCode:503});
    if (!recheck()) throw Object.assign(Error('Paper approval expired. Reconnect your agent.'),{statusCode:403});
    const id = continuous.start(thesisId,{...defaults,market:plan.market,marketRules,notionalUsd:plan.notionalUsd,bookMaxAgeMs:1000},variants,false,record.connection,key);
    return receipt(id);
  }
  app.post<{Body:{name?:string;host?:string;experiment?:DispersionExperiment|BtcExperiment}}>('/api/agent-connections', async (request,reply) => {
    const {name,host}=request.body ?? {};
    if (typeof name !== 'string' || !name.trim() || name.trim().length>48 || typeof host !== 'string' || !agentHosts.some(h=>h===host))
      return reply.code(400).send({error:'Provide an agent name and a supported host.'});
    const grant=store.requestAgent(name.trim(),host,request.body.experiment === undefined ? undefined : parseExperiment(request.body.experiment));
    return reply.header('Cache-Control','no-store').code(201).send({...grant,approvalPath:'/connect/'+grant.id});
  });
  app.get<{Params:Params}>('/api/agent-connections/:id', async (request,reply) => {
    const row=store.pairing(request.params.id);
    if (!row) return reply.code(404).send({error:'Connection expired. Request a new approval link.'});
    return reply.header('Cache-Control','no-store').send({name:row.name,host:row.host,approved:!!row.thesis,experiment:row.experiment && (!row.thesis || identity.account(request)?.keys.includes(store.get(String(row.thesis))?.walletOwner ?? '')) ? JSON.parse(String(row.experiment)) : null});
  });
  app.post<{Params:Params;Body:{market?:string;notionalUsd?:number;visibility?:string;existingId?:string}}>('/api/agent-connections/:id/approve', async(request,reply)=>{
    const user=identity.account(request);
    if (!user || !identity.originOf(request)) return reply.code(401).send({error:'Sign in on v0cap to approve your agent.'});
    const {market,notionalUsd:size,visibility,existingId}=request.body ?? {};
    if(existingId!==undefined && (typeof existingId!=='string'||!existingId||visibility!=='private'))
      return reply.code(400).send({error:'Choose a private workspace.'});
    if (!isArenaMarket(market) || typeof size!=='number' || !Number.isFinite(size) || size<0.01 || size>maxReplayNotionalUsd ||
      (visibility!=='public' && visibility!=='private')) return reply.code(400).send({error:'Choose a market, visibility and valid paper size.'});
    const pending = store.pairing(request.params.id);
    if (!pending) return reply.code(404).send({error:'Approval link expired.'});
    const plan: DispersionExperiment | BtcExperiment | null = pending.experiment ? JSON.parse(String(pending.experiment)) : null;
    if(existingId!==undefined && (plan || pending.thesis && pending.thesis!==existingId))
      return reply.code(409).send({error:'This request cannot attach to that workspace.'});
    if (plan && (plan.market !== market || plan.notionalUsd !== size)) return reply.code(409).send({error:'Paper scope differs from the proposed experiment.'});
    if (pending.thesis && !user.keys.includes(store.get(String(pending.thesis))?.walletOwner ?? ''))
      return reply.code(403).send({error:'This connection belongs to another account.'});
    if (!pending.thesis) {
      const listing=await catalog().catch(()=>undefined);
      if (!listing?.markets.some(m=>m.market===market && !m.paperBlocker)) return reply.code(409).send({error:'Market unavailable for paper simulation.'});
    }
    const previous = store.pairing(request.params.id)?.thesis;
    const thesisId = previous ? String(previous) : store.approvePairing(request.params.id,user,market,size,'private',existingId);
    const ownsGrant = () => {
      const record = store.get(thesisId);
      return record?.connection?.id===request.params.id && !!record?.agent?.paper && record.agent.expiresAt > Date.now() && user.keys.includes(record.walletOwner ?? '');
    };
    if (!ownsGrant()) return reply.code(403).send({error:'Paper approval is unavailable.'});
    return plan ? launchExperiment(thesisId,request.params.id,plan,ownsGrant) :
      {thesisId,...(existingId && {arenaPath:'/arena?workspace='+encodeURIComponent(thesisId)})};
  });
  app.get<{Params:Params}>('/api/agent-connections/:id/status',async(request,reply)=>{
    const token=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? '')?.[1];
    const row=token && store.connectionStatus(request.params.id,token);
    if (!row) return reply.code(401).send({error:'Invalid or expired connection.'});
    if (row.thesis && !store.authenticate(String(row.thesis),request.headers.authorization)) return reply.code(401).send({error:'Connection revoked.'});
    const runId = row.thesis && continuous.requested(String(row.thesis),request.params.id);
    return reply.header('Cache-Control','no-store').send(row.thesis ? {status:'approved',...(runId && {runId,arenaPath:'/arena?workspace='+row.thesis+'&run='+runId,runStatus:continuous.latest(String(row.thesis),String(runId))?.status}),workspace:'/api/theses/'+row.thesis,mcp:'/api/theses/'+row.thesis+'/mcp'} : {status:'pending'});
  });
  const captures = new Map<string, { controller: AbortController; done: Promise<void> }>();
  const streams = new Set<() => void>();
  const privacyRingsStatus = createPrivacyRingsProbe();
  const releaseReviews = new Map<string, DevnetReleaseTerms>();
  const funding = openFundingReconciliation(directory, store, app.log);
  const campaigns = schedulePaperCampaigns(store, app.log, recoverRecording, (record, lock) => launchForward(record, lock, lock.id));

  async function recordingBlocker(market: ArenaMarket, variants: Thesis['variants']) {
    const listing = await catalog().catch(() => undefined);
    if (!listing || listing.stale) return 'A fresh Phoenix market catalog is required to start recording.';
    const instrument = listing.markets.find(row => row.market === market);
    if (!instrument) return 'This market is no longer listed on Phoenix.';
    if (variants.some(v=>v.draft.lookbackMs) && (market !== 'SOL-PERP' || variants.some(v=>!v.draft.lookbackMs))) return 'Use SOL-PERP and the same minute window for every variation.';
    if (instrument.paperBlocker) return instrument.paperBlocker;
    if (usesCoinGecko(variants) && !instrument.coinGeckoId) return 'This rule needs a CoinGecko derivatives mapping for the selected instrument.';
  }
  function recoverRecording(record: StoredThesis) {
    const { thesis } = record;
    const trial = thesis.trial;
    if (trial?.status !== 'recording' || captures.has(trial.id) || evidence.hasForwardCapture(trial.id, Date.now())) return;
    const archived = store.completedTrials(thesis).find(item => item.id === trial.id && item.commitment === trial.commitment && isVerifiedPrivateRound(item));
    thesis.trial = archived ?? { ...trial, status: 'failed', error: 'Recording was interrupted before the report was saved.' };
    finishCampaignRun(thesis.campaign, thesis.trial);
    store.update(record, archived ? 'Recovered a completed Phoenix paper round.' : thesis.trial.error!);
    if (archived) funding.queue(thesis.id, archived);
  }

  function assessReadiness(thesis: Thesis, settlement?: DevnetSettlementReceipt) {
    return evaluateCapitalReadiness(thesis, store.completedTrials(thesis), settlement, trial => store.runFunding(thesis.id, trial));
  }

  async function settlementFor(thesisId: string, boundWallet: string | undefined) {
    if (!boundWallet) return;
    const receipt = await readWalletSettlement(boundWallet);
    if (receipt?.wallet === boundWallet && store.get(thesisId)?.devnetWallet === boundWallet) return receipt;
  }

  async function researchTape(thesis: Thesis, roundId: unknown) {
    const market = thesis.market ?? 'SOL-PERP';
    const completed = () => store.completedTrials(thesis)
      .filter(trial => trial.report?.market === market && isVerifiedPrivateRound(trial));
    if (roundId !== undefined) {
      const round = completed().find(trial => trial.id === roundId);
      return round && join(directory, 'tapes', round.id);
    }
    const shared = sharedTape(market);
    if (shared && await fileAccess(join(shared, 'phoenix.ndjson')).then(() => true, () => false)) return shared;
    const recent = completed().sort((left, right) => right.lockedAt - left.lockedAt)[0];
    return recent && join(directory, 'tapes', recent.id);
  }

  function matchesRelease(thesis: Thesis, reference: Pick<DevnetReleaseTerms, 'trialCommitment' | 'evidenceId' | 'ruleFingerprint'>) {
    if ((thesis.market ?? 'SOL-PERP') !== 'SOL-PERP') return;
    const readiness = assessReadiness(thesis);
    const candidate = readiness.variants.find(variant => variant.ruleFingerprint === reference.ruleFingerprint);
    const variant = thesis.trial?.variants.find(item => item.ruleFingerprint === reference.ruleFingerprint);
    if (thesis.trial?.commitment !== reference.trialCommitment || readiness.evidenceId !== reference.evidenceId || !candidate || !variant) return;
    return { candidate, variant, readiness, complete: thesis.trial.status === 'complete' };
  }

  function authorize(request: ThesisRequest, reply: FastifyReply, ownerOnly = false) {
    const sessionRecord = request.headers.authorization === 'Bearer wallet-session' ? store.get(request.params.id) : undefined;
    const access = sessionRecord?.walletOwner && identity.account(request)?.keys.includes(sessionRecord.walletOwner)
      ? {role:'owner' as const, record:sessionRecord} : store.authenticate(request.params.id, request.headers.authorization);
    if (!access) {
      reply.code(401).send({ error: 'A valid thesis key is required.' });
      return;
    }
    if (ownerOnly && access.role !== 'owner') {
      reply.code(403).send({ error: 'The thesis owner must approve this action in v0cap.' });
      return;
    }
    recoverRecording(access.record);
    return access;
  }

  const publicSol=solMarketDisplay();
  const reserveContext=()=>{
    const limit = Number(process.env.MARKET_REPS_DAILY_LIVE_CAPTURES || 120);
    return Number.isSafeInteger(limit) && limit > 0 && !evidence.reserveLiveCapture(Date.now(),15_000,limit);
  };
  const upstream=feed??phoenixContinuousFeed(reserveContext);
  const data=terminalData(app,catalog,(market):import('@market-reps/arena-contract').CrossVenuePerpContext|undefined=>continuous.lastContext(market),reserveContext);
  const terminal=registerTerminalStream(app,async market=>(await catalog()).markets.some(item=>item.market===market),data);
  const continuous = openContinuousPaper(directory, (market,rules,stop,publish,context,funding,lastContextAt)=>
    upstream(market,rules,stop,(event,at)=>{
      if(market==='SOL-PERP')publicSol.observe(event,at);
      publish(event,at);
    },context,funding,lastContextAt), message => app.log.warn(message),terminal);
  app.get('/api/arena/sol-market',async(_request,reply)=>reply.header('Cache-Control','no-store').send(publicSol.snapshot()));

  const solArena = openSolArena(directory);
  solArena.interrupt();
  const solJobs = new Set<Promise<void>>();
  const solStop = new AbortController();
  app.addHook('preClose', async () => {
    solStop.abort();
    await Promise.allSettled(solJobs);
    solArena.close();
  });
  const solRoot = root + '/:id/sol-runs';
  app.get<{Params: Params}>(solRoot, async (request, reply) => {
    if (authorize(request, reply)) return reply.header('Cache-Control','no-store').send(solArena.list(request.params.id));
  });
  app.post<{Params: Params; Body: {reviewedVersion: number; reference: string; seconds?: number}}>(solRoot, async (request, reply) => {
    const access = authorize(request, reply);
    if (!access) return;
    const { thesis } = access.record;
    if (access.role === 'agent' && !access.record.agent?.paper) return reply.code(403).send({error: 'Paper permission required.'});
    const { reviewedVersion, reference, seconds = 120 } = request.body ?? {};
    const variant = thesis.variants.find(v => labVariantRef(v.draft) === reference);
    if (reviewedVersion !== thesis.version || !variant || (thesis.market ?? 'SOL-PERP') !== 'SOL-PERP' ||
        !Number.isSafeInteger(seconds) || seconds < 20 || seconds > 900) return reply.code(409).send({error: 'Review a SOL variant and a 20 to 900 second paper window.'});
    try {
      const { id, artifact } = await solArena.start(thesis.id, variant, () => {
        const current = authorize(request, reply);
        return current?.record.thesis.version === reviewedVersion && (current.role === 'owner' || current.record.agent?.paper === true);
      });
      const job = captureFrozen(artifact, solArena.folder(id), seconds, id, undefined, solStop.signal)
        .then(() => solArena.finish(thesis.id, id)).catch(error => { solArena.stop(id); request.log.info(String(error)); });
      solJobs.add(job);
      void job.finally(() => solJobs.delete(job));
      return reply.code(202).send({id, digest: artifact.digest});
    } catch (err) {
      if (!reply.sent) return reply.code(409).send({error: err instanceof Error ? err.message : 'Freeze failed.'});
    }
  });
  app.post<{Params: Params & {run: string}; Body: {digest: string; wallet: string; cluster: PromotionTerms['cluster']}}>(
    solRoot + '/:run/promotions', async (request, reply) => {
      if (!authorize(request, reply, true)) return;
      try {
        const {digest, wallet, cluster} = request.body;
        const terms = await solArena.select(request.params.id, request.params.run, digest, wallet, cluster);
        return { terms, message: promotionMessage(terms) };
      } catch (error) { return reply.code(409).send({error: String(error)}); }
    });
  app.post<{Params: Params & {promotion: string}; Body: {signature: string}}>(
    root + '/:id/sol-promotions/:promotion/approval', async (request, reply) => {
      if (!authorize(request, reply, true)) return;
      try {
        await solArena.approve(request.params.id, request.params.promotion, request.body.signature);
        return {approved: true};
      } catch (error) { return reply.code(409).send({error: String(error)}); }
    });
  const runResults = (id:string, phase:'active'|'finished', publicLabels=false) => [...continuous.publicResults(id,phase,publicLabels), ...solArena.results(id,phase)];
  const ownerRuns = (id:string) => listArenaSimulations(store,[id],() => [...runResults(id,'active'), ...runResults(id,'finished')]);
  app.get('/api/identity/paper-runs',async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const user=identity.account(request);
    if(!user)return reply.code(401).send({error:'Sign in to open your paper runs.'});
    const workspaces=new Map(user.keys.flatMap(store.walletTheses).map(w=>[String(w.id),w]));
    const rows=Array.from(workspaces,([workspace,w])=>{
      const title=String(w.title),manage='/terminal?'+new URLSearchParams({view:'workspace',market:String(w.market),accountThesis:workspace});
      const runs=continuous.runDirectory(workspace).map(r=>{
        const query=new URLSearchParams({workspace,run:r.id});
        const inspect='/terminal?view=signals&'+query;
        return {...r,title,workspace,inspect,href:'/arena?'+query};
      });
      const other=listArenaSimulations(store,[workspace],id=>[...solArena.results(id,'active'),...solArena.results(id,'finished')]);
      return [...runs,...other.map(r=>({id:r.id,market:r.market,status:r.status,startedAt:r.startedAt??0,title:r.label,workspace,href:manage}))];
    }).flat().sort((a,b)=>b.startedAt-a.startedAt);
    return rows;
  });
  app.get<{Params:Params;Querystring:{run?:string;selection?:string}}>(root+'/:id/workspace',async(request,reply)=>{
    const access=authorize(request,reply,true);
    if(!access)return;
    reply.header('Cache-Control','private, no-store');
    const {id}=request.params;
    const index=Number(request.query.selection??0);
    if(!Number.isSafeInteger(index)||index<0)return reply.code(400).send({error:'Invalid strategy.'});
    const run=continuous.workspace(id,request.query.run,index);
    if(request.query.run!==undefined && !run)return reply.code(404).send({error:'Paper run not found.'});
    if(run?.variants.length && !run.variants[index])return reply.code(400).send({error:'Unknown variant.'});
    const {title,market}=access.record.thesis;
    return {title,market,run,runs:continuous.runDirectory(id).map(({id,startedAt,status,names})=>({id,startedAt,status,count:names.length}))};
  });
  app.get<{Params:Params & {run:string}}>(root+'/:id/continuous/:run/runtime',async(request,reply)=>{
    if(!authorize(request,reply,true))return;
    const runtime=continuous.runtimeCode(request.params.id,request.params.run);
    return runtime?reply.header('Cache-Control','private, no-store').send(runtime):
      reply.code(404).send({error:'No verified executable is available for this run.'});
  });
  app.post<{Params:Params & {run:string};Body:{variantId:string;requestId:string;title?:string;values?:number[]}}>(
    root+'/:id/continuous/:run/branch',async(request,reply)=>{
      const access=authorize(request,reply,true);
      if(!access)return;
      const user=identity.account(request);
      if(!user || !identity.originOf(request) || !user.keys.includes(access.record.walletOwner??''))
        return reply.code(403).send({error:'Sign in as the workspace owner.'});
      const {id,run}=request.params;
      const {variantId,requestId,title,values}=request.body??{};
      const fork=title!==undefined;
      if(typeof requestId!=='string'||!/^[a-zA-Z0-9_-]{8,80}$/.test(requestId)||
        (fork ? typeof title!=='string'||!title.trim()||title.length>120||values!==undefined : !Array.isArray(values)||!values.length))
        return reply.code(400).send({error:'Name a private fork or choose one to five variations.'});
      const base=continuous.forkableStrategies(id,run).get(variantId);
      if(!base)return reply.code(404).send({error:'This version is unavailable for copying.'});
      const key='branch:'+commitment({id,run,variantId,requestId,title,values});
      const existing=()=>continuous.derivedRun(key);
      const prior=existing();
      if(prior)return {workspace:prior.thesis,run:prior.id};
      const size=access.record.thesis.notionalUsd;
      let plan;
      try { plan=branchPlan(base,size,values??[]); }
      catch(e){return reply.code(400).send({error:e instanceof Error?e.message:'Invalid values.'});}
      const {market}=base;
      const variants=freezeVariants(plan.variants,market);
      const blocked=await recordingBlocker(market,variants);
      if(blocked)return reply.code(409).send({error:blocked});
      const marketRules=await fetchPhoenixMarketRules(marketBase(market)).catch(()=>undefined);
      if(!marketRules)return reply.code(503).send({error:'Waiting for fresh Phoenix market rules.'});
      if(!authorize(request,reply,true))return;
      const duplicate=existing();
      if(duplicate)return {workspace:duplicate.thesis,run:duplicate.id};
      const settings=base.kind==='rule'?{execution:base.execution,runtimeSha256:base.runtimeSha256}:undefined;
      // A fork starts private and inherits neither the source's grant nor any listing.
      const workspace=fork?store.create(title!.trim(),size,plan.variants,market,'private',user.owner,settings).thesis.id:id;
      const started=continuous.start(workspace,{...defaults,...settings?.execution,market,marketRules,notionalUsd:size,bookMaxAgeMs:1000},
        variants,false,undefined,key,plan.btc,settings?.runtimeSha256);
      return reply.code(201).send({workspace,run:started});
    });
  app.get<{Params:Params & {run:string};Querystring:{sequence?:string;selection?:string}}>(root+'/:id/continuous/:run/inspect',async(request,reply)=>{
    if(!authorize(request,reply))return;
    reply.header('Cache-Control','private, no-store');
    const seq=request.query.sequence===undefined?undefined:Number(request.query.sequence);
    if(seq!==undefined && (!Number.isSafeInteger(seq)||seq<1))return reply.code(400).send({error:'Invalid packet sequence.'});
    const selection=Number(request.query.selection??0);
    if(!Number.isSafeInteger(selection)||selection<0)return reply.code(400).send({error:'Invalid strategy.'});
    const {id,run}=request.params;
    const evidence=continuous.inspectRun(id,run,seq,selection)??(selection===0?await solArena.inspect(id,run,seq):undefined);
    return evidence??reply.code(404).send({error:'Recorded packet unavailable.'});
  });
  const publicationPath = root + '/:id/publications';
  app.get<{Params:Params}>(publicationPath,async(request,reply) => {
    const access = authorize(request,reply,true);
    if (!access) return;
    const published = new Map(store.publications().filter(row => row.thesis === request.params.id).map(row => [row.run,row]));
    const shared = new Set(store.sharedTemplates().filter(t => t.thesis === request.params.id).map(t => t.id));
    const forkable = continuous.forkableStrategies(request.params.id);
    const templates = new Map(continuous.replayTemplates(request.params.id).map(t => [t.id,t]));
    return reply.header('Cache-Control','private, no-store').send(ownerRuns(request.params.id).map(({id,label,market,status,mode}) => {
      const template = templates.get(id);
      return {id,label,market,status,mode,forkable:forkable.has(id),publicFork:!!published.get(id)?.forkJson,scoreOnly:!!published.get(id)?.scoreOnly,published:published.has(id),receiptsShared:!!published.get(id)?.receipts,
        ...(template && {templateShared:shared.has(id),limitBps:template.limitBps})};
    }));
  });
  app.put<{Params:Params & {run:string};Body:{visibility?:'unlisted'|'public'|'private'; published?:boolean; templateShared?:boolean;receiptsShared?:boolean}}>(publicationPath+'/:run',async(request,reply) => {
    if (!identity.originOf(request)) return reply.code(403).send({error:'Use the workspace to publish.'});
    const access = authorize(request,reply,true);
    if (!access) return;
    const user = identity.account(request);
    if (!user || (access.record.walletOwner && !user.keys.includes(access.record.walletOwner)))
      return reply.code(403).send({error:'Sign in with the owning account to publish a run.'});
    const {id, run} = request.params;
    if (Object.keys(request.body ?? {}).length !== 1)
      return reply.code(400).send({error:'Choose one sharing setting.'});
    const {visibility,published,templateShared,receiptsShared} = request.body ?? {};
    if (visibility !== undefined) {
      if (!['private','public','unlisted'].includes(visibility) || Object.keys(request.body).length !== 1)
        return reply.code(400).send({error:'Choose one Arena visibility.'});
      if (!ownerRuns(id).some(row => row.id === run)) return reply.code(404).send({error:'Unknown simulation.'});
      const template = continuous.replayTemplates(id).find(t => t.id === run);
      const fork = visibility === 'public' ? continuous.forkableStrategies(id).get(run) : undefined;
      if (visibility === 'public' && !fork) return reply.code(409).send({error:'This run has no editable template. You can list its private score.'});
      if (!access.record.walletOwner) {
        access.record.walletOwner=user.owner;
        store.update(access.record,'Linked this workspace to its signed-in owner.');
      }
      store.setArenaVisibility(id,run,access.record.walletOwner,visibility,fork,template);
      return {id:run,publicFork:visibility === 'public',published:visibility !== 'unlisted',scoreOnly:visibility === 'private',receiptsShared:false,
        ...(template && {templateShared:visibility === 'public'})};
    }
    if (store.publications().some(p => p.thesis === id && p.run === run && (p.scoreOnly || (p.forkJson && receiptsShared === undefined))))
      return reply.code(409).send({error:'Choose Arena visibility to change a private strategy listing.'});
    if(typeof receiptsShared==='boolean' && published===undefined && templateShared===undefined){
      return store.setReceiptSharing(id,run,access.record.walletOwner??user.owner,receiptsShared)?{id:run,receiptsShared}:reply.code(409).send({error:'Share results first.'});
    }
    if (!((typeof published === 'boolean' && templateShared === undefined) || (typeof templateShared === 'boolean' && published === undefined)))
      return reply.code(400).send({error:'Choose one sharing setting.'});
    const template = templateShared !== undefined && continuous.replayTemplates(id).find(t => t.id === run);
    if (templateShared !== undefined && !template) return reply.code(400).send({error:'This strategy has no editable public replay.'});
    if (!ownerRuns(id).some(row => row.id === run)) return reply.code(404).send({error:'Unknown run in this workspace.'});
    if (!access.record.walletOwner) {
      access.record.walletOwner=user.owner;
      store.update(access.record,'Linked this workspace to its signed-in owner.');
    }
    if (template && templateShared !== undefined) {
      store.setTemplate(id,access.record.walletOwner,template,templateShared);
      return {id:run,templateShared};
    }
    store.setPublication(id,run,access.record.walletOwner,published!);
    return {id:run,published};
  });
  const publishedSnapshot = publicSimulationSnapshot(store,(id,phase) => runResults(id,phase,true));
  const snapshot=()=>{
    const receipts=new Set(store.publications().filter(p=>p.receipts).map(p=>p.run));
    return publishedSnapshot().map(row=>receipts.has(row.id)?row:{...row,events:undefined});
  };
  app.get<{Params:{id:string}}>('/api/arena/forks/:id', async (request,reply) => {
    reply.header('Cache-Control','no-store');
    const entry = store.publications().find(p=>p.run===request.params.id && !p.scoreOnly);
    return entry?.forkJson ? JSON.parse(entry.forkJson) : reply.code(404).send({error:'This strategy is no longer available to fork.'});
  });
  app.get('/api/arena/templates', async (_request,reply) => reply.header('Cache-Control','no-store').send(
    store.sharedTemplates().map(({id,label,limitBps}) => ({id,label,limitBps,market:'SOL-PERP'}))));
  app.get<{Querystring:{simulation?:string;sequence?:string}}>('/api/arena/decisions', async (request,reply) => {
    reply.header('Cache-Control','no-store');
    const {simulation,sequence} = request.query;
    if (sequence !== undefined && (!simulation || !Number.isSafeInteger(Number(sequence)+1) || Number(sequence)<1))
      return reply.code(400).send({error:'Invalid decision window.'});
    return sharedDecisions(store,continuous,simulation,sequence === undefined ? undefined : Number(sequence));
  });
  app.get<{Params:{id:string;sequence:string}}>('/api/arena/simulations/:id/events/:sequence',async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    const {id}=request.params,seq=Number(request.params.sequence);
    if(!Number.isSafeInteger(seq)||seq<1)return reply.code(400).send({error:'Invalid event.'});
    const share=store.publications().find(p=>p.run===id);
    const template=store.sharedTemplates().find(t=>t.id===id);
    const result=share && (share.receipts || template) && continuous.publicEvent(share.thesis,id,seq,template,!!share.receipts);
    if(result && !share?.receipts){result.events=[];if(!result.decision)return reply.code(404).send({error:'Public event unavailable.'});}
    const visible=result && snapshot().find(r=>r.id===id);
    return visible ? {...result,label:visible.label} : reply.code(404).send({error:'Public event unavailable.'});
  });
  registerPublicSimulationFeed(app, snapshot);
  app.get('/api/arena/simulations', async (_request,reply) => reply.header('Cache-Control','no-store').send(snapshot()));

  app.get<{Params:{experiment:string};Querystring:{before?:string}}>('/api/arena/experiments/:experiment/windows',async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    const id=request.params.experiment;
    const visible=snapshot().filter(row=>row.pair?.experiment_id===id);
    if (visible.length!==2) return reply.code(404).send({error:'Published comparison unavailable.'});
    const publication=store.publications().find(p=>p.run===visible[0].id);
    const before=Number(request.query.before ?? Number.MAX_SAFE_INTEGER);
    if (!Number.isSafeInteger(before) || before<1) return reply.code(400).send({error:'Invalid window cursor.'});
    const page=publication && continuous.ledger(publication.thesis,id,before);
    if (!page) return reply.code(404).send({error:'Published comparison unavailable.'});
    return {experiment_id:id,hypothesis_title:visible[0].pair!.hypothesis_title,next:page.next,
      windows:page.entries.flatMap(entry=>(entry.changes.windows ?? []).map((w: import('./sol-cohort-paper.ts').PairWindow)=>({
        experiment_id:w.experiment_id,cohort_start_slot:w.cohort_start_slot,coingecko_snapshot_id:w.coingecko_snapshot_id,
        window_at:w.window_at,decision_at:w.decision_at,divergence_at:w.actions[0]!==w.actions[1]?w.decision_at:null,
        phoenix_l2:{slot:w.book.slot,received_at:w.received_at,bids:w.book.bids,asks:w.book.asks},
        coingecko_snapshot_age_ms:w.snapshot_age_ms,coingecko_eight_venues_fresh:w.snapshot_usable,
        control:w.actions[0],challenger:w.actions[1],
      })))};
  });
  app.get<{Params:Params;Querystring:{before?:string}}>(root+'/:id/experiments',async(request,reply)=>{
    if (!authorize(request,reply)) return;
    const before=Number(request.query.before ?? Number.MAX_SAFE_INTEGER);
    if (!Number.isSafeInteger(before) || before<1) return reply.code(400).send({error:'Invalid experiment cursor.'});
    const rows=continuous.experiments(request.params.id,before);
    return {experiments:rows.slice(0,20).map(r=>({...r,arenaPath:'/arena?workspace='+request.params.id+'&run='+r.id})),next:rows.length>20?rows[19].cursor:null};
  });
  app.post<{Params:Params;Body:{requestId:string;experiment:DispersionExperiment|BtcExperiment}}>(root+'/:id/experiments',async(request,reply)=>{
    const access = authorize(request,reply);
    if (!access) return;
    if (!access.record.agent?.paper) return reply.code(403).send({error:'Approve a paper workspace first.'});
    if (typeof request.body?.requestId !== 'string' || !/^[a-zA-Z0-9_-]{8,80}$/.test(request.body.requestId)) return reply.code(400).send({error:'Provide a stable experiment request ID.'});
    const plan = parseExperiment(request.body?.experiment);
    return launchExperiment(request.params.id,request.body.requestId,plan,() => {
      const record = store.authenticate(request.params.id,request.headers.authorization)?.record;
      return access.role === 'owner' || !!record?.agent?.paper;
    });
  });
  app.get<{Params:Params & {run:string};Querystring:{after?:string}}>(root+'/:id/continuous/:run',async(request,reply)=>{
    if (!authorize(request,reply)) return;
    const after = Number(request.query.after ?? 0);
    if (!Number.isSafeInteger(after) || after<0) return reply.code(400).send({error:'Invalid comparison cursor.'});
    const run = continuous.latest(request.params.id,request.params.run,after);
    return run ? reply.header('Cache-Control','no-store').send({run}) : reply.code(404).send({error:'Paper run not found.'});
  });
  app.get<{Params:Params}>(root+'/:id/continuous', async (request,reply) => {
    const access = authorize(request,reply);
    if (!access) return;
    return reply.header('Cache-Control','no-store').send({run:continuous.latest(request.params.id)});
  });
  app.get<{Params: Params & {run:string}; Querystring:{before?:string}}>(root+'/:id/continuous/:run/ledger',async(request,reply)=>{
    if (!authorize(request,reply)) return;
    const before=Number(request.query.before ?? Number.MAX_SAFE_INTEGER);
    if (!Number.isSafeInteger(before) || before<1) return reply.code(400).send({error:'Invalid ledger cursor.'});
    const ledger=continuous.ledger(request.params.id,request.params.run,before);
    if (!ledger) return reply.code(404).send({error:'Paper run not found.'});
    return reply.header('Cache-Control','no-store').send({...ledger,entries:ledger.entries.map(e=>({...e,terminalPath:'/terminal?workspace='+request.params.id+'&run='+request.params.run+'&sequence='+e.sequence}))});
  });
  app.post<{Params:Params;Body:{reviewedVersion?:number;preset?:string}}>(root+'/:id/continuous', async (request,reply) => {
    const access = authorize(request,reply);
    if (!access) return;
    if (access.role==='agent' && !access.record.agent?.paper) return reply.code(403).send({error:'Ask the owner to approve a paper connection.'});
    const {thesis} = access.record;
    const market = thesis.market ?? 'SOL-PERP';
    if (request.body?.reviewedVersion !== thesis.version) return reply.code(409).send({error:'Review the current rules before starting.'});
    const active = continuous.activeStandard(thesis.id);
    if (active) return {run:continuous.latest(thesis.id,active)};
    const relative=request.body?.preset===relativeBasisPreset;
    const twoSided=request.body?.preset===twoSidedBasisPreset;
    const basis=twoSided || relative || request.body?.preset===solBasisPreset;
    if(basis && (market!=='SOL-PERP'||thesis.variants.length))return reply.code(409).send({error:'Start this experiment in an empty SOL-PERP workspace.'});
    const pair=request.body?.preset===breakoutPairPreset;
    const showcase=pair || request.body?.preset==='sol-cohort-v1';
    if(request.body?.preset!==undefined && !basis && !showcase) return reply.code(400).send({error:'Unknown experiment preset.'});
    if(showcase && (market!=='SOL-PERP' || (!pair && thesis.notionalUsd!==200000) || thesis.variants.length)) return reply.code(409).send({error:pair?'Start the pair in an empty SOL-PERP workspace.':'Start the showcase in an empty SOL-PERP workspace with $200,000 paper size.'});
    if (!basis && !showcase && !thesis.variants.length) return reply.code(400).send({error:'Add at least one strategy rule first.'});
    const variants = freezeVariants(twoSided?twoSidedBasisVariants():relative?relativeBasisVariants():basis?solBasisVariants():thesis.variants,market);
    const blocked = showcase ? null : await recordingBlocker(market,variants);
    if (blocked) return reply.code(409).send({error:blocked});
    const marketRules = await fetchPhoenixMarketRules(marketBase(market)).catch(()=>undefined);
    if (!marketRules) return reply.code(503).send({error:'Fresh Phoenix market rules are unavailable.'});
    if (store.get(thesis.id)?.thesis.version !== thesis.version) return reply.code(409).send({error:'Rules changed during review. Try again.'});
    const current=authorize(request,reply);
    if (!current) return;
    if (current.role==='agent' && !current.record.agent?.paper) return reply.code(403).send({error:'Paper permission required.'});
    if (showcase && !pair && !Number.isFinite((marketRules as typeof marketRules & {makerFee?:number}).makerFee))
      return reply.code(503).send({error:'Phoenix maker fee is unavailable.'});
    const fork = current.record.forkSettings;
    const started = continuous.start(thesis.id,{...defaults,...fork?.execution,...(basis && {holdMs:solBasisHoldMs}),market,marketRules,notionalUsd:thesis.notionalUsd,bookMaxAgeMs:1000},variants,pair ? breakoutPairPreset : showcase,current.record.connection,undefined,undefined,fork?.runtimeSha256);
    return reply.code(202).send({run:continuous.latest(thesis.id,started)});
  });
  app.post<{Params:Params & {run:string};Body:{strategyDigest?:string;useCurrentDrafts?:boolean}}>(root+'/:id/continuous/:run/replay',async(request,reply)=>{
    const access = authorize(request,reply);
    if (!access) return;
    const {thesis} = access.record;
    const {strategyDigest,useCurrentDrafts} = request.body ?? {};
    if ((strategyDigest !== undefined && (typeof strategyDigest !== 'string' || !/^[a-f0-9]{64}$/.test(strategyDigest))) ||
        (useCurrentDrafts !== undefined && typeof useCurrentDrafts !== 'boolean') || (strategyDigest && useCurrentDrafts))
      return reply.code(400).send({error:'Choose a strategy digest or the current drafts.'});
    try {
      const replay = await continuous.replay(thesis.id,request.params.run,{strategyDigest,
        ...(useCurrentDrafts && {drafts:freezeVariants(thesis.variants,thesis.market ?? 'SOL-PERP')})});
      if (!replay) return reply.code(404).send({error:'Paper run not found.'});
      return reply.header('Cache-Control','no-store').send(replay);
    } catch (error) { return reply.code(409).send({error:error instanceof Error ? error.message : 'Paper replay failed.'}); }
  });
  app.post<{Params:Params;Body:{runId?:string}}>(root+'/:id/continuous/stop',async(request,reply)=>{
    if (!authorize(request,reply,true)) return;
    if (!request.body?.runId || !continuous.stop(request.params.id,request.body.runId)) return reply.code(404).send({error:'Paper run not found.'});
    return {run:continuous.latest(request.params.id,request.body.runId)};
  });

  app.addHook('onReady', async () => { continuous.restore();
    const context=continuous.lastContext('SOL-PERP');
    if(context)publicSol.observe({kind:'cross-venue-context',market:'SOL-PERP',context},context.receivedAt);
    funding.start(); campaigns.start(); });
  app.addHook('onClose', async () => { await funding.close(); store.close(); });
  app.addHook('preClose', async () => {
    campaigns.close();
    await continuous.close();
    for (const close of streams) close();
    for (const { controller } of captures.values()) controller.abort();
    await Promise.allSettled([...captures.values()].map(capture => capture.done));
  });

  app.post<{ Body: { title?: unknown; notionalUsd?: unknown; starterId?: unknown; catalogId?:unknown; forkId?:unknown; threshold?:unknown; market?: unknown; visibility?: unknown } }>(root, async (request, reply) => {
    const title = typeof request.body?.title === 'string' ? request.body.title.trim() : '';
    const size = request.body?.notionalUsd;
    if (!title || title.length > 120 || typeof size !== 'number' || !Number.isFinite(size) || size < 0.01 || size > maxReplayNotionalUsd) {
      return reply.code(400).send({ error: 'Enter a thesis title and a valid USD order size.' });
    }
    const market = request.body?.market ?? 'SOL-PERP';
    if (!isArenaMarket(market)) return reply.code(400).send({ error: 'Choose a canonical Phoenix instrument.' });
    const listing = await catalog().catch(() => undefined);
    if (!listing) return reply.code(503).send({ error: 'Phoenix market catalog is temporarily unavailable.' });
    const instrument = listing.markets.find(row => row.market === market);
    if (!instrument && listing.stale) return reply.code(503).send({error:'Waiting for the current Phoenix market list. Retry shortly.'});
    if (!instrument) return reply.code(400).send({ error: 'This instrument is absent from the Phoenix catalog.' });
    if (instrument.paperBlocker && !instrument.sharedReplay) return reply.code(409).send({ error: instrument.paperBlocker });
    const selected = marketResearchStarters(market).find(starter => starter.id === request.body?.starterId);
    if (request.body?.starterId !== undefined && (!selected || selected.question !== title)) {
      return reply.code(400).send({ error: 'Select a supported starting question or start from your own idea.' });
    }
    const visibility=request.body.visibility ?? 'private';
    if(visibility!=='private' && visibility!=='public') return reply.code(400).send({error:'Choose public or private.'});
    const wallet=identity.account(request)?.owner;
    if (visibility==='public' && !wallet) return reply.code(401).send({error:'Sign in to publish a simulation.'});
    let variants = selected?.variants;
    if (request.body.catalogId !== undefined) {
      if (!wallet || !identity.originOf(request)) return reply.code(401).send({error:'Sign in to run a library strategy.'});
      const strategy=officialStrategies.find(s=>s.id===request.body.catalogId && s.market===market);
      if (!strategy || selected) return reply.code(400).send({error:'Choose a valid library strategy for this market.'});
      const threshold=request.body.threshold ?? strategy.draft.threshold;
      const bounds=labSignals[strategy.draft.kind];
      if (typeof threshold!=='number' || !Number.isFinite(threshold) || threshold<bounds.min || threshold>bounds.max)
        return reply.code(400).send({error:'Invalid signal threshold.'});
      variants=[{name:strategy.name,draft:{...strategy.draft,threshold}}];
      if (strategy.control) variants.push({name:'Control',draft:{...strategy.control,variantId:'library-control'}});
    }
    let forkSettings:StoredThesis['forkSettings'];
    if (request.body.forkId !== undefined) {
      if (!wallet || !identity.originOf(request)) return reply.code(401).send({error:'Sign in to fork a strategy.'});
      const listing = store.publications().find(p=>p.run===request.body.forkId && !p.scoreOnly);
      const fork:ArenaFork|undefined = listing?.forkJson ? JSON.parse(listing.forkJson) : undefined;
      if (!fork || fork.kind !== 'rule' || fork.market !== market || variants)
        return reply.code(409).send({error:'This strategy is no longer available to fork.'});
      variants = [{name:fork.label,draft:fork.draft}];
      forkSettings = {execution:fork.execution,runtimeSha256:fork.runtimeSha256};
    }
    const created=store.create(title,size,variants,market,'private',wallet,forkSettings);
    return reply.code(201).send(wallet?{thesis:created.thesis,token:'wallet-session'}:created);
  });

  app.post(root+'/:id/visibility',async(_request,reply) =>
    reply.code(410).send({error:'Choose an individual simulation in the workspace to publish or unpublish.'}));
  app.get<{ Params: Params }>(root + '/:id', async (request, reply) => authorize(request, reply)?.record.thesis);

  app.get<{ Params: Params & { reference: string }; Querystring: { version?: string } }>(
    root + '/:id/variants/:reference/sol-submission', async (request, reply) => {
      const access = authorize(request, reply, true);
      if (!access) return;
      const { thesis } = access.record;
      if ((thesis.market ?? 'SOL-PERP') !== 'SOL-PERP' || request.query.version !== String(thesis.version))
        return reply.code(409).send({ error: 'Review the current SOL-PERP thesis version before exporting.' });
      const variant = thesis.variants.find(row => labVariantRef(row.draft) === request.params.reference);
      if (!variant) return reply.code(404).send({ error: 'Strategy variant not found.' });
      if (variant.draft.kind !== 'momentum' || variant.draft.conditions?.length)
        return reply.code(422).send({ error: 'The frozen SOL pilot supports a single momentum rule.' });
      return reply.header('Cache-Control', 'no-store').header('Content-Disposition', 'attachment; filename="sol-strategy.json"')
        .send({ name: variant.name, rules_json: variant.draft });
    });

  app.get<{ Params: Params; Querystring: { commitment?: string; windowStartAt?: string; baseline?: string; challenger?: string; roundId?: string } }>(
    root + '/:id/paired-decision', async (request, reply) => {
      const access = authorize(request, reply, true);
      if (!access) return;
      reply.header('Cache-Control', 'private, no-store');
      const { thesis } = access.record;
      const { commitment: reviewed, windowStartAt, baseline, challenger, roundId } = request.query;
      const round = roundId === undefined ? undefined : store.completedTrials(thesis).find(item => item.id === roundId && item.report?.market === (thesis.market ?? 'SOL-PERP') && isVerifiedPrivateRound(item));
      const saved = roundId === undefined ? thesis.replay : round;
      const report = saved?.report;
      if (!report || report.commitment !== reviewed) return reply.code(409).send({ error: 'This report changed. Open the latest replay evidence.' });
      const window = report.windows.find(item => item.startAt === Number(windowStartAt));
      const variants = saved.variants;
      const left = variants.findIndex(variant => labVariantRef(variant.draft) === baseline);
      const right = variants.findIndex(variant => labVariantRef(variant.draft) === challenger);
      if (!window || left < 0 || right < 0 || left === right) return reply.code(400).send({ error: 'Choose one recorded window and two different rules.' });
      const spec = round?.execution ?? { ...defaults, notionalUsd: thesis.notionalUsd };
      const sourceRound = roundId ?? thesis.replay?.sourceRoundId;
      const priorTape = sourceRound === undefined && store.completedTrials(thesis).find(item => item.report?.tapeId === report.tapeId);
      const tape = await researchTape(thesis, sourceRound ?? (priorTape ? priorTape.id : undefined));
      const source = tape && await loadStrategyLab(tape, spec, round?.execution?.marketRules, thesis.market, report.entryCutoffAt).catch(() => undefined);
      if (!source || source.tapeId !== report.tapeId) return reply.code(404).send({ error: 'The exact market tape for this report is unavailable.' });
      const pair = source.compareWindow(variants, window.startAt, left, right, report.protocol === 'strategy-lab-replay-v2');
      if (JSON.stringify(pair.sides.map(side => side.decision)) !== JSON.stringify([window.decisions[left], window.decisions[right]])) {
        return reply.code(409).send({ error: 'The recorded window could not be reproduced by the current replay engine.' });
      }
      return pair;
    });

  app.get<{ Params: Params }>(root + '/:id/readiness', async (request, reply) => {
    const access = authorize(request, reply);
    if (!access) return;
    const { thesis, devnetWallet } = access.record;
    if (access.role !== 'owner') return assessReadiness(thesis);
    const settlement = await settlementFor(thesis.id, devnetWallet);
    const latest = store.get(thesis.id) ?? access.record;
    return { ...assessReadiness(latest.thesis, settlement?.wallet === latest.devnetWallet ? settlement : undefined),
      boundDevnetWallet: latest.devnetWallet };
  });

  const roundsFor = (thesis: Thesis) => store.completedTrials(thesis)
    .filter(isVerifiedPrivateRound).filter(trial => trial.report.market === (thesis.market ?? 'SOL-PERP')).sort((left, right) => right.lockedAt - left.lockedAt);

  app.get<{Params:Params}>(root+'/:id/inspector',async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const access=authorize(request,reply,true);
    if(!access)return;
    const {thesis}=access.record;
    return [
      ...continuous.runDirectory(thesis.id),
      ...solArena.list(thesis.id).map(r=>({id:r.id,status:r.status,market:'SOL-PERP',names:[{name:r.label}]})),
      ...roundsFor(thesis).map(r=>({id:r.id,market:r.report.market,status:'Recorded',startedAt:r.lockedAt,
        names:r.variants.map(v=>({name:v.name,reference:labVariantRef(v.draft)})),commitment:r.commitment,
        windows:r.report.windows.map(w=>w.startAt)}))
    ];
  });

  app.get<{ Params: Params & { roundId: string }; Querystring: { commitment?: string; reference?: string; windowStartAt?: string } }>(
    root + '/:id/rounds/:roundId/decision-trace', async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      const access = authorize(request, reply, true);
      if (!access) return;
      const { thesis } = access.record;
      const round = roundsFor(thesis).find(row => row.id === request.params.roundId);
      if (!round) return reply.code(404).send({ error: 'Saved round unavailable.' });
      const { commitment, reference, windowStartAt } = request.query;
      if (commitment !== round.commitment) return reply.code(409).send({ error: 'This round has a different lock.' });
      const variant = round.variants.find(item => labVariantRef(item.draft) === reference);
      const at = Number(windowStartAt);
      if (!reference || !variant || !round.report.windows.some(row => row.startAt === at)) {
        return reply.code(400).send({ error: 'Select a saved strategy rule and decision window.' });
      }
      const ledger = store.paperRun(thesis.id, round);
      if (!ledger) return reply.code(409).send({ error: 'This round has no verified paper ledger.' });
      try { return await tracePaperDecision(join(directory, 'tapes', round.id), round, ledger, reference, at); }
      catch (error) {
        request.log.warn({ err: error, roundId: round.id }, 'Decision trace verification failed');
        return reply.code(409).send({ error: 'The recorded tape could not reproduce this locked decision.' });
      }
    });

  app.get<{ Params: Params & { roundId: string }; Querystring: { commitment?: string } }>(
    root + '/:id/rounds/:roundId/execution-comparison', async (request, reply) => {
      const access = authorize(request, reply, true);
      if (!access) return;
      reply.header('Cache-Control', 'private, no-store');
      const { thesis } = access.record;
      const round = roundsFor(thesis).find(item => item.id === request.params.roundId && item.report.market === 'SOL-PERP');
      if (!round) return reply.code(404).send({ error: 'Select a saved SOL-PERP paper round.' });
      if (request.query.commitment !== round.commitment) {
        return reply.code(409).send({ error: 'The selected forward lock changed. Reopen the saved round.' });
      }
      try { return await compareSolExecution(join(directory, 'tapes', round.id), round); }
      catch (error) {
        request.log.warn({ err: error }, 'SOL execution comparison could not be reproduced');
        return reply.code(409).send({ error: 'The saved SOL tape could not reproduce this execution comparison.' });
      }
    });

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
    return { evidence: skip, url: skipLink(origin, skip.id, skip.market), expiresAt: record.agent!.expiresAt };
  });

  app.get<{ Params: Params }>(root + '/:id/selected-evidence', async (request, reply) => {
    const access = authorize(request, reply);
    if (!access) return;
    const agent = access.record.agent;
    const selection = agent && agent.expiresAt > Date.now() ? agent.selection : undefined;
    const evidence = selection && store.selectedSkip(access.record.thesis.id, selection.id);
    if (!selection || !evidence) return reply.code(404).send({ error: 'Select Ask why on a skipped entry in this thesis first.' });
    return { evidence, url: skipLink(selection.origin, evidence.id, evidence.market), expiresAt: agent!.expiresAt };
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
    const getLedger = (item: typeof round) => item && funding.prepare(thesis.id, item).catch(error => {
      request.log.warn({ err: error, roundId: item.id }, 'Could not verify the saved paper run ledger');
      return undefined;
    });
    const [ledger, baselineLedger] = await Promise.all([getLedger(round), getLedger(baseline)]);
    return { version: thesis.version, latestId: latest?.id, reviewedId: reviewedRoundId, round, baseline,
      ledger, baselineLedger, funded: round && ledger && store.runFunding(thesis.id, round, ledger),
      baselineFunded: baseline && baselineLedger && store.runFunding(thesis.id, baseline, baselineLedger),
      replayBaseline: round && store.replayBaseline(thesis, round),
      campaignReview: thesis.campaign && reviewPaperCampaign(thesis.campaign, rounds,
        item => store.runFunding(thesis.id, item), item => store.paperRun(thesis.id, item)),
      history: rounds.map(item => ({ id: item.id, lockedAt: item.lockedAt, comparableWindows: item.report.comparableWindows })) } satisfies PrivateRounds;
  });

  app.post<{ Params: Params; Body: { roundId?: string } }>(root + '/:id/rounds/funding', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    const { thesis } = access.record;
    const round = roundsFor(thesis).find(item => item.id === request.body?.roundId);
    if (!round) return reply.code(404).send({ error: 'This completed private round is unavailable.' });
    try { return await funding.reconcile(thesis.id, round); }
    catch (error) {
      if (error instanceof FundingHistoryPending) return reply.code(409).send({ error: error.message, retryAt: error.retryAt });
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
    const access = authorize(request, reply, true);
    if (!access) return;
    const deployment = await privacyRingsStatus();
    const settlement = deployment.status === 'verified' ? await settlementFor(access.record.thesis.id, access.record.devnetWallet) : undefined;
    return { ...deployment, settlement };
  });

  app.post<{ Params: Params; Body: { wallet?: unknown } }>(root + '/:id/privacy-rings/wallet-challenge', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    const wallet = request.body?.wallet;
    if (typeof wallet !== 'string' || !isAddress(wallet)) return reply.code(400).send({ error: 'Select a valid Solana devnet wallet.' });
    const challenge = createDevnetWalletChallenge(access.record.thesis.id, wallet, arenaOrigin);
    access.record.walletChallenge = challenge;
    store.save(access.record);
    return { nonce: challenge.nonce, expiresAt: challenge.expiresAt, message: devnetWalletMessage(challenge) };
  });

  app.post<{ Params: Params; Body: { nonce?: unknown; signature?: unknown } }>(root + '/:id/privacy-rings/verify-wallet', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    const { record } = access;
    const challenge = record.walletChallenge;
    const { nonce, signature } = request.body ?? {};
    if (!challenge || challenge.thesisId !== record.thesis.id || challenge.nonce !== nonce || Date.now() >= challenge.expiresAt ||
      typeof signature !== 'string' || !verifyWalletMessage(challenge.wallet, devnetWalletMessage(challenge), signature)) {
      return reply.code(409).send({ error: 'The wallet proof is invalid or expired. Connect the exact devnet wallet again.' });
    }
    delete record.walletChallenge;
    if (record.devnetWallet !== challenge.wallet) delete record.devnetReleaseApproval;
    record.devnetWallet = challenge.wallet;
    store.update(record, 'Devnet wallet verified for this thesis.');
    releaseReviews.delete(record.thesis.id);
    return { wallet: challenge.wallet };
  });

  app.get<{ Params: Params }>(root + '/:id/phoenix-devnet', async (request, reply) => {
    if (authorize(request, reply, true)) return checkPhoenixDevnet();
  });

  type ReleaseInput = Pick<DevnetReleaseTerms, 'trialCommitment' | 'evidenceId' | 'ruleFingerprint' | 'wallet'> & { grantState?: string; grantSalt?: string; grantRun?: string };
  app.post<{ Params: Params; Body: ReleaseInput }>(root + '/:id/devnet-release', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    const { trialCommitment, evidenceId, ruleFingerprint, wallet, grantState, grantSalt, grantRun } = request.body ?? {};
    if (typeof wallet !== 'string' || !isAddress(wallet) || ![trialCommitment, evidenceId, ruleFingerprint].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))) {
      return reply.code(400).send({ error: 'Review a locked strategy and select a Solana devnet wallet.' });
    }
    if ([grantState, grantSalt, grantRun].some(value => value !== undefined) && (typeof grantRun !== 'string' || !/^[a-f0-9-]{36}$/.test(grantRun) || typeof grantState !== 'string' || !isAddress(grantState) || typeof grantSalt !== 'string' || !/^[a-f0-9]{64}$/.test(grantSalt))) {
      return reply.code(400).send({ error: 'Supply the frozen run ID, grant account and 32-byte hex salt from the owner receipt.' });
    }
    const reference = { trialCommitment, evidenceId, ruleFingerprint };
    const { id } = access.record.thesis;
    if (access.record.devnetWallet !== wallet) return reply.code(409).send({ error: 'Verify this wallet for the thesis before reviewing release.' });
    const selected = matchesRelease(access.record.thesis, reference);
    if (!selected) return reply.code(409).send({ error: 'The locked rule or readiness evidence changed.' });
    releaseReviews.delete(id);
    const frozen = await solArena.releaseBinding(id, selected.variant, grantRun);
    const [destination, settlement] = await Promise.all([
      checkPhoenixDevnet(frozen && grantState && grantSalt ? { wallet, state: grantState, salt: grantSalt, frozen } : undefined), settlementFor(id, wallet),
    ]);
    const current = store.get(id);
    const gate = current && matchesRelease(current.thesis, reference);
    if (!gate || current?.devnetWallet !== wallet) return reply.code(409).send({ error: 'The wallet, locked rule or readiness evidence changed.' });
    const blockers: string[] = [];
    if (!gate.complete || gate.candidate.status !== 'paper-qualified') blockers.push('This frozen variant must clear Capital Readiness.');
    if (destination.status !== 'verified') blockers.push('Phoenix Perps native SOL collateral is unavailable on verified devnet accounts.');
    else if (!destination.trader || destination.accountedLamports === undefined) blockers.push('The guard vault needs a registered Phoenix trader on devnet.');
    if (!destination.guard) blockers.push('An immutable collateral guard and a ready owner grant for this exact frozen run must be verified.');
    if (settlement?.wallet !== wallet) blockers.push('The wallet needs its own verified Privacy Rings devnet settlement receipt.');
    if (!frozen) blockers.push('Complete a frozen SOL paper run with these exact rules before release.');
    const review: DevnetReleaseReview = { destination, blockers, frozen };
    if (blockers.length || !destination.guard || !destination.trader || !frozen) return review;
    const now = Date.now();
    for (const [key, terms] of releaseReviews) if (terms.expiresAt <= now) releaseReviews.delete(key);
    if (releaseReviews.size >= 128 && !releaseReviews.has(id)) return reply.code(429).send({ error: 'Too many pending devnet reviews.' });
    const terms: DevnetReleaseTerms = { nonce: randomUUID(), expiresAt: now + 300_000, thesisId: id, ...reference,
      wallet, returnWallet: wallet, frozen, policy: gate.readiness.policy, cluster: 'devnet', genesis: devnetGenesis, fundingLamports: Number(releaseLamports), guard: destination.guard,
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
    if (!terms || terms.wallet !== access.record.devnetWallet || terms.nonce !== nonce || typeof signature !== 'string' || !verifyDevnetReleaseApproval(terms, signature)) {
      return reply.code(409).send({ error: 'The wallet approval is missing, expired, or differs from the reviewed terms.' });
    }
    const selected = matchesRelease(access.record.thesis, terms);
    if (!selected) return reply.code(409).send({ error: 'The locked rule or readiness evidence changed.' });
    const [destination, settlement, frozen] = await Promise.all([
      checkPhoenixDevnet({ wallet: terms.wallet, state: terms.guard.state, salt: terms.guard.salt, frozen: terms.frozen }), settlementFor(id, terms.wallet), solArena.releaseBinding(id, selected.variant, terms.frozen.run),
    ]);
    const current = store.get(id);
    const gate = current && matchesRelease(current.thesis, terms);
    if (!current || current.devnetWallet !== terms.wallet || !gate?.complete || gate.candidate.status !== 'paper-qualified' || releaseReviews.get(id) !== terms || Date.now() >= terms.expiresAt ||
      !frozen || frozen.artifactDigest !== terms.frozen.artifactDigest || frozen.paperEvidence !== terms.frozen.paperEvidence ||
      destination.status !== 'verified' || !destination.guard || promotionMessage(destination.guard) !== promotionMessage(terms.guard) || destination.program !== terms.phoenixProgram || destination.trader !== terms.phoenixTrader ||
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
    if ((thesis.market ?? 'SOL-PERP') !== 'SOL-PERP') return reply.code(409).send({ error: 'This market is paper only.' });
    const readiness = assessReadiness(thesis);
    const candidate = readiness.variants.find(variant => variant.ruleFingerprint === request.body?.ruleFingerprint);
    if (!candidate || request.body?.evidenceId !== readiness.evidenceId) {
      return reply.code(409).send({ error: 'The requested rule or evidence is stale. Refresh Capital Readiness.' });
    }
    if (candidate.status !== 'paper-qualified' || thesis.trial?.status !== 'complete') {
      return reply.code(409).send({ error: 'This locked variant is still building forward evidence.', missing: candidate.checks.filter(check => !check.passed) });
    }
    const funding = assessReadiness(thesis, await settlementFor(thesis.id, access.record.devnetWallet));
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
    const payload = JSON.stringify(labRulePayload(draft, record.thesis.market));
    if (variants.some(variant => variant !== existing && variant.name.toLowerCase() === name.toLowerCase())) {
      return reply.code(409).send({ error: 'Give each variant a distinct name.' });
    }
    if (variants.some(variant => variant !== existing && JSON.stringify(labRulePayload(variant.draft, record.thesis.market)) === payload)) {
      return reply.code(409).send({ error: 'These exact rules are already in the thesis.' });
    }
    if (!existing && variants.length >= 5) return reply.code(409).send({ error: 'Remove a proposal in v0cap before adding another variant.' });
    if (existing?.name === name && existing.hypothesis === hypothesis && JSON.stringify(labRulePayload(existing.draft, record.thesis.market)) === payload) return record.thesis;
    const proposal = { name, draft, ...(access.role === 'agent' && record.agent?.paper && record.connection && {agent:record.connection}), ...(hypothesis && { hypothesis }) };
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
    const market = access.record.thesis.market ?? 'SOL-PERP';
    if ((request.query.symbol !== undefined && request.query.symbol !== market) || request.query.window !== 'recorded') {
      return reply.code(400).send({ error: 'Use the recorded window for ' + market + ' on this thesis.' });
    }
    const spec = { ...defaults, notionalUsd: access.record.thesis.notionalUsd };
    const tape = await researchTape(access.record.thesis, request.query.roundId);
    if (!tape) return reply.code(404).send({ error: 'No matching tape is available. Lock a paper round to capture one for this market.' });
    const source = await loadStrategyLab(tape, spec, undefined, access.record.thesis.market).catch(() => undefined);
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
    const tape = await researchTape(access.record.thesis, request.body.roundId);
    if (!tape) return reply.code(404).send({ error: 'No matching tape is available. Lock a paper round to capture one for this market.' });
    const source = await loadStrategyLab(tape, { ...defaults, notionalUsd: access.record.thesis.notionalUsd }, undefined, access.record.thesis.market).catch(() => undefined);
    if (!source) return reply.code(503).send({ error: 'The recorded Phoenix feature tape is unavailable.' });
    return source.inspectMetrics(queries);
  });

  app.post<{ Params: Params; Body: { roundId?: string } }>(root + '/:id/replay', async (request, reply) => {
    const access = authorize(request, reply);
    if (!access) return;
    const { variants, notionalUsd } = access.record.thesis;
    if (variants.length < 2) return reply.code(409).send({ error: 'Propose at least two variants.' });
    if (variants.some(v=>v.draft.lookbackMs)) return reply.code(409).send({error:'Replay minute breakouts using the continuous run ID and its ordered Phoenix tape.'});
    const spec = { ...defaults, notionalUsd };
    const lockedAt = Date.now();
    const tape = await researchTape(access.record.thesis, request.body?.roundId);
    if (!tape) return reply.code(404).send({ error: 'No matching tape is available. Lock a paper round to capture one for this market.' });
    const source = await loadStrategyLab(tape, spec, undefined, access.record.thesis.market).catch(() => undefined);
    if (!source) return reply.code(503).send({ error: 'The recorded Phoenix replay tape is unavailable.' });
    const currentAccess = authorize(request, reply);
    if (!currentAccess) return;
    const { record } = currentAccess;
    if (JSON.stringify(record.thesis.variants) !== JSON.stringify(variants)) {
      return reply.code(409).send({ error: 'Drafts changed during preparation. Review them and replay again.' });
    }
    const hash = commitment({ protocol: 'strategy-lab-replay-v2', tapeId: source.tapeId, spec, variants, lockedAt });
    const report = source.evaluate(variants.map(variant => variant.draft), hash, lockedAt, undefined, undefined, true);
    if (record.thesis.trial) store.preserveReplayBaseline(record.thesis, record.thesis.trial);
    if(record.thesis.replay)store.archiveReplay(record.thesis.id,record.thesis.replay);
    record.thesis.replay = { variants, report, ...(request.body?.roundId && { sourceRoundId: request.body.roundId }) };
    store.update(record, `Recorded replay completed with ${report.comparableWindows} comparable windows.`);
    return record.thesis.replay;
  });

  app.post<{ Params: Params; Body: { durationSeconds?: number; reviewedVersion?: number; repeatTrialId?: string; includeCoinGecko?: boolean;
    reviewedReplayCommitment?: string } }>(root + '/:id/forward', async (request, reply) => {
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
    const reviewedReplay = request.body?.reviewedReplayCommitment;
    if (reviewedReplay !== undefined && (prior || thesis.replay?.report.commitment !== reviewedReplay ||
      JSON.stringify(thesis.replay.variants) !== JSON.stringify(sourceVariants))) {
      return reply.code(409).send({ error: 'The replay or reviewed rules changed. Replay the current proposals before locking.' });
    }
    if (sourceVariants.length < 2 || thesis.trial?.status === 'recording' || thesis.campaign?.status === 'active') {
      return reply.code(409).send({ error: 'A forward lock requires at least two variants and no active trial or paper campaign on this thesis.' });
    }
    if (request.body?.includeCoinGecko !== undefined && typeof request.body.includeCoinGecko !== 'boolean') {
      return reply.code(400).send({ error: 'includeCoinGecko must be a boolean.' });
    }
    const market = thesis.market ?? 'SOL-PERP';
    if (sourceVariants.some(v=>v.draft.lookbackMs)) return reply.code(409).send({error:'Use a continuous paper run for 15-minute breakout rules.'});
    const blocked = await recordingBlocker(market, sourceVariants);
    if (blocked) return reply.code(409).send({ error: blocked });
    const needsCoinGecko = usesCoinGecko(sourceVariants);
    if (needsCoinGecko && request.body?.includeCoinGecko === false) {
      return reply.code(400).send({ error: 'The cross-venue basis rule requires a shared CoinGecko snapshot.' });
    }
    const includeCoinGecko = request.body?.includeCoinGecko ?? (needsCoinGecko || market === 'SOL-PERP' && !sourceVariants.some(variant =>
      variant.draft.conditions?.some(rule => rule.metric === 'realized_volatility_bps' || rule.metric === 'mark_to_index_basis_bps' || rule.metric === 'relative_perp_premium_bps')));
    if (prior && (prior.execution?.market ?? 'SOL-PERP') !== market) {
      return reply.code(409).send({ error: 'The previously reviewed lock belongs to a different market.' });
    }
    const sharedStream = !prior || prior.execution?.market !== undefined;
    const marketRules = sharedStream ? prior?.execution?.marketRules ?? await fetchPhoenixMarketRules(marketBase(market)).catch(() => undefined) : undefined;
    if (sharedStream && !marketRules) return reply.code(503).send({ error: 'Phoenix market rules are unavailable. The trial has not started.' });
    if (store.get(thesis.id)?.thesis.version !== thesis.version) {
      return reply.code(409).send({ error: 'The thesis changed while loading market rules. Review it and try again.' });
    }
    const spec = prior?.execution ? parsePerpStrategySpec(prior.execution) : { ...defaults, notionalUsd: thesis.notionalUsd };
    const execution = { ...spec, bookMaxAgeMs: 1_000, ...(marketRules && { market, marketRules }) } as const;
    if (!launchForward(record, { durationSeconds: duration, variants: freezeVariants(sourceVariants, market), execution, includeCoinGecko })) {
      return reply.code(409).send({ error: 'The shared Phoenix recorder is busy. Try again after its current window.' });
    }
    return reply.code(202).send(thesis);
  });

  app.post<{ Params: Params; Body: { durationSeconds?: number; roundLimit?: number; intervalHours?: number; reviewedVersion?: number;
    repeatTrialId?: string } }>(root + '/:id/campaign', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    const { record } = access;
    const { thesis } = record;
    const { durationSeconds = 900, roundLimit = 3, intervalHours = 12, repeatTrialId, reviewedVersion } = request.body ?? {};
    if (!Number.isSafeInteger(durationSeconds) || durationSeconds < 60 || durationSeconds > 900 ||
        !Number.isSafeInteger(roundLimit) || roundLimit < 2 || roundLimit > 5 ||
        !Number.isSafeInteger(intervalHours) || intervalHours < 1 || intervalHours > 24) {
      return reply.code(400).send({ error: 'Choose 2–5 rounds, 1–24 hours apart, and a 60–900 second capture.' });
    }
    if (reviewedVersion !== thesis.version || thesis.campaign?.status === 'active' || thesis.trial?.status === 'recording') {
      return reply.code(409).send({ error: 'Review the latest thesis and wait for any active round or campaign to finish.' });
    }
    const market = thesis.market ?? 'SOL-PERP';
    const prior = repeatTrialId === undefined ? undefined : thesis.trial;
    if (repeatTrialId !== undefined && (!prior || prior.id !== repeatTrialId || !hasVerifiedForwardLock(prior) ||
        (prior.execution?.market ?? 'SOL-PERP') !== market)) {
      return reply.code(409).send({ error: 'The previous lock for this market could not be verified.' });
    }
    const variants = prior?.variants ?? freezeVariants(thesis.variants, market);
    if (variants.length !== 2 || new Set(variants.map(variant => variant.ruleFingerprint)).size !== 2 ||
        new Set(variants.map(variant => labVariantRef(variant.draft))).size !== 2) {
      return reply.code(400).send({ error: 'Review exactly two distinct strategy rules for this campaign.' });
    }
    if (variants.some(v=>v.draft.lookbackMs)) return reply.code(409).send({error:'Use a continuous paper run for 15-minute breakout rules.'});
    const blocked = await recordingBlocker(market, variants);
    if (blocked) return reply.code(409).send({ error: blocked });
    let execution = prior?.execution;
    if (!execution) {
      const marketRules = await fetchPhoenixMarketRules(marketBase(market)).catch(() => undefined);
      if (!marketRules) return reply.code(503).send({ error: 'Phoenix market rules are unavailable. The campaign has not started.' });
      execution = { ...defaults, notionalUsd: thesis.notionalUsd, bookMaxAgeMs: 1_000, market, marketRules };
    }
    if (store.get(thesis.id)?.thesis.version !== reviewedVersion) {
      return reply.code(409).send({ error: 'The thesis changed while loading market rules. Review it and try again.' });
    }
    thesis.campaign = lockPaperCampaign({ durationSeconds, intervalHours, roundLimit, execution, variants, includeCoinGecko: usesCoinGecko(variants) });
    store.update(record, `Paper campaign locked for up to ${roundLimit} Phoenix ${market} rounds.`);
    campaigns.track(thesis.id);
    return reply.code(202).send(thesis);
  });

  app.post<{ Params: Params; Body: { campaignId?: string } }>(root + '/:id/campaign/stop', async (request, reply) => {
    const access = authorize(request, reply, true);
    if (!access) return;
    const { record } = access;
    const campaign = record.thesis.campaign;
    if (!campaign || request.body?.campaignId !== campaign.lock.id || campaign.status !== 'active') {
      return reply.code(409).send({ error: 'This paper campaign is no longer active.' });
    }
    campaign.status = 'stopped';
    return store.update(record, 'Paper campaign stopped. Any round already recording will finish.');
  });

  function launchForward(record: StoredThesis, settings: ForwardSettings, campaignId?: string) {
    const { thesis } = record;
    const { durationSeconds, variants, execution, includeCoinGecko } = settings;
    const market = execution.market ?? 'SOL-PERP';
    const marketRules = execution.marketRules;
    const campaign = campaignId && thesis.campaign;
    const id = randomUUID();
    const lockedAt = Date.now();
    if (campaignId && (!campaign || campaign.lock.id !== campaignId || campaign.status !== 'active' ||
        campaign.runs.length >= campaign.lock.roundLimit || lockedAt >= campaign.lock.expiresAt)) return false;
    const endsAt = lockedAt + durationSeconds * 1_000;
    const spec = parsePerpStrategySpec(execution);
    const tail = exitTailMs(spec);
    if (!evidence.claimForwardCapture(id, lockedAt, endsAt + tail + 30_000)) return false;
    const trial: ThesisTrial = { id, status: 'recording', lockedAt, endsAt, variants, execution, exitCoverage: 'scheduled-exits-v1', commitment: '' };
    trial.commitment = forwardRoundCommitment(trial);
    try {
      if (store.get(thesis.id)?.thesis.version !== thesis.version) {
        evidence.releaseForwardCapture(id);
        return false;
      }
      if (thesis.previousTrial) store.archive(thesis, thesis.previousTrial);
      if (thesis.trial?.status === 'complete') {
        store.archive(thesis, thesis.trial);
        thesis.previousTrial = thesis.trial;
      }
      store.preserveReplayBaseline(thesis, trial);
      thesis.trial = trial;
      if (campaign) campaign.runs.push({ id, startedAt: lockedAt, status: 'recording' });
      store.update(record, campaign ? `Paper campaign round ${campaign.runs.length} is recording.` :
        `${trial.variants.length} variants locked for a ${durationSeconds}s Phoenix ${market} forward trial.`);
    } catch (error) {
      evidence.releaseForwardCapture(id);
      throw error;
    }

    const controller = new AbortController();
    const done = (async () => {
      const folder = join(directory, 'tapes', id);
      try {
        await recordPerp(folder, spec, durationSeconds, controller.signal, evidence, undefined, includeCoinGecko, marketRules && { id: market, rules: marketRules }, tail);
        if (controller.signal.aborted) throw new Error('Interrupted capture');
        const source = await loadStrategyLab(folder, spec, marketRules, market, endsAt);
        const report = source.evaluate(trial.variants.map(variant => variant.draft), trial.commitment, trial.lockedAt, undefined, undefined, true);
        if (report.startedAt < trial.lockedAt) throw new Error('Capture started before the lock');
        const completed = { ...trial, status: 'complete', report } as const;
        if (!isVerifiedPrivateRound(completed)) throw new Error('The round did not produce a verified forward report.');
        store.savePaperRun(thesis.id, completed, createPaperRunLedger(completed, source));
        store.archive(thesis, completed);
        const saved = store.change(thesis.id, latest => {
          if (latest.thesis.trial?.id !== id || latest.thesis.trial.status !== 'recording') return;
          latest.thesis.trial = completed;
          finishCampaignRun(latest.thesis.campaign, completed);
          return `Forward trial completed with ${report.comparableWindows} comparable windows.`;
        });
        if (saved) funding.queue(thesis.id, completed);
      } catch (error) {
        app.log.warn({ err: error, roundId: id }, 'Thesis forward trial could not be completed');
        store.change(thesis.id, latest => {
          if (latest.thesis.trial?.id !== id || latest.thesis.trial.status !== 'recording') return;
          const message = controller.signal.aborted ? 'Forward recording was interrupted.' : 'Phoenix capture or replay did not complete.';
          latest.thesis.trial = { ...trial, status: 'failed', error: message };
          finishCampaignRun(latest.thesis.campaign, latest.thesis.trial);
          return message;
        });
      } finally {
        captures.delete(id);
        evidence.releaseForwardCapture(id);
      }
    })();
    captures.set(id, { controller, done });
    return true;
  }
}
