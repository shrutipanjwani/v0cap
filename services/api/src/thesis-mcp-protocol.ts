import { readFile } from 'node:fs/promises';
import { isArenaMarket, describeLabRule, labMetrics, labSignals, labVariantRef, summarizeLabExecution } from '@market-reps/arena-contract';
import type { LabReport, Thesis } from '@market-reps/arena-contract';

type ThesisApi = <T>(path?: string, body?: unknown) => Promise<T>;

export const thesisMcpProtocols = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const metricProperties = {
  metric: { enum: Object.keys(labMetrics) },
  lookbackMs: { type: 'integer', minimum: 1 },
};
const roundId = { type: 'string', description: 'Use this thesis’s completed forward tape for research. Omit to use the shared recording.' };
const tools = [
  { name:'list_paper_experiments',description:'Find this workspace’s private experiment links and run IDs, newest first.',inputSchema:{type:'object',properties:{before:{type:'integer',minimum:1}},additionalProperties:false},annotations:{readOnlyHint:true}},
  { name:'launch_btc_experiment',description:'Run the BTC catalog original and five variations privately at the approved size. Pass the runtimeSha256 from the trader’s replay. Change only slice count, grid spacing, slow EMA period or RSI entry level. Returns the Arena link.',
    inputSchema:{type:'object',properties:{requestId:{type:'string',minLength:8,maxLength:80},preset:{enum:['twap','grid','ema','rsi']},notionalUsd:{type:'number'},runtimeSha256:{type:'string',pattern:'^[a-f0-9]{64}$'},values:{type:'array',minItems:1,maxItems:6,uniqueItems:true,items:{type:'integer'}}},required:['requestId','preset','notionalUsd','values','runtimeSha256'],additionalProperties:false}},
  { name:'launch_dispersion_experiment', description:'Start one private SOL 15-minute breakout experiment within the approved paper size. Put the original dispersion limit first, followed by up to five variations. Reuse the request ID on retry. Returns the private Arena link.',
    inputSchema:{type:'object',properties:{requestId:{type:'string',minLength:8,maxLength:80},notionalUsd:{type:'number'},limitsBps:{type:'array',minItems:2,maxItems:6,uniqueItems:true,items:{type:'number'}}},required:['requestId','notionalUsd','limitsBps'],additionalProperties:false}},
  { name:'get_experiment_ledger',description:'Read the exact run and its decision, order, fill, fee and funding ledger. Entries link to the same packet in Terminal. Follow next for earlier activity.',
    inputSchema:{type:'object',properties:{runId:{type:'string'},before:{type:'integer',minimum:1},after:{type:'integer',minimum:0,description:'Only include closed trade contributions settled after this packet in the attribution.'}},required:['runId'],additionalProperties:false},annotations:{readOnlyHint:true}},
  { name:'start_paper_simulation', description:'Start the current frozen variants on live Phoenix data at the paper size approved by the owner; each run starts private. Requires a paper connection.',inputSchema:{type:'object',properties:{reviewedVersion:{type:'integer'},preset:{enum:['sol-breakout-dispersion-v1','sol-cohort-v1','sol-bid-depth-basis-v1','sol-relative-premium-v1','sol-two-sided-basis-v1'],description:'Choose sol-breakout-dispersion-v1 for SOL breakout and its eight-venue price dispersion challenger at the approved size. Use sol-bid-depth-basis-v1 for Phoenix bid support with five CoinGecko basis-range limits and a two-minute hold. Use sol-relative-premium-v1 to compare five minimum Phoenix discounts to the CoinGecko median contract-to-index premium. Use sol-two-sided-basis-v1 for paired long and short paper controls and CoinGecko challengers. Presets require an empty SOL-PERP workspace.'}},required:['reviewedVersion'],additionalProperties:false} },
  { name: 'replay_continuous_paper', description: 'Replay the workspace’s BTC or SOL forward paper tape and verify its saved ledger. Select a single frozen strategy digest if desired. SOL breakout also supports edited minute breakout drafts.',
    inputSchema:{type:'object',properties:{runId:{type:'string'},strategyDigest:{type:'string',pattern:'^[a-f0-9]{64}$'},useCurrentDrafts:{type:'boolean'}},required:['runId'],additionalProperties:false} },
  { name: 'get_continuous_paper', description: 'Read the locked continuous paper account, last book, fees, funding and per-strategy results for this workspace.',
    inputSchema: {type:'object',properties:{},additionalProperties:false}, annotations:{readOnlyHint:true} },
  { name: 'get_phoenix_execution_skill', description: 'Read the v0cap Phoenix execution guide before proposing or reviewing Phoenix perp strategies, paper fills, and funding evidence.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'get_phoenix_features', description: 'Read the recorded evidence for the saved thesis market, supported entry rules, and versioned metric catalog with units and allowed lookbacks.',
    inputSchema: { type: 'object', properties: { symbol: { type: 'string', description: 'The exact Phoenix market ID of this thesis.' }, window: { const: 'recorded' }, roundId },
      required: ['window'], additionalProperties: false } },
  { name: 'inspect_phoenix_metrics', description: 'Check coverage and sampled quantiles for candidate metrics at the saved size on the research tape. Use this for draft design before an independent forward trial.',
    inputSchema: { type: 'object', properties: {
      roundId, queries: { type: 'array', minItems: 1, maxItems: 8, items: {
        type: 'object', properties: metricProperties, required: ['metric'], additionalProperties: false } },
    }, required: ['queries'], additionalProperties: false } },
  { name: 'submit_variant', description: 'Propose a deterministic entry rule with optional AND conditions. Give each challenger a stable variantId to keep it alongside its baseline.',
    inputSchema: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 80 },
      hypothesis: { type: 'string', minLength: 1, maxLength: 240 },
      rules_json: { type: 'object', properties: {
        kind: { enum: Object.keys(labSignals) },
        threshold: { type: 'number' },
        lookbackMs: { const: 900000, description: '15 completed minute highs, evaluated on the first book of each minute. Use breakout with threshold 0.' },
        variantId: { type: 'string', minLength: 1, maxLength: 40, pattern: '^[a-z][a-z0-9-]{0,39}$' },
        conditions: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'object',
          properties: { ...metricProperties, operator: { enum: ['gte', 'lte'] }, threshold: { type: 'number' } },
          required: ['metric', 'operator', 'threshold'], additionalProperties: false } },
      },
        required: ['kind', 'threshold'], additionalProperties: false } }, required: ['name', 'rules_json'], additionalProperties: false } },
  { name: 'start_frozen_sol_paper', description: 'Freeze a reviewed SOL momentum variant and run its one-lot forward paper pilot in Arena.',
    inputSchema: { type: 'object', properties: { reviewedVersion: {type:'integer'}, reference:{type:'string'}, seconds:{type:'integer',minimum:20,maximum:900} },
      required: ['reviewedVersion','reference'], additionalProperties:false } },
  { name: 'get_frozen_sol_runs', description: 'List frozen SOL paper runs for this thesis and their artifact digests.',
    inputSchema: { type: 'object', properties:{}, additionalProperties:false } },
  { name: 'run_paired_replay', description: 'Run two to five current drafts on a single recorded Phoenix tape at the saved order size.',
    inputSchema: { type: 'object', properties: { roundId }, additionalProperties: false } },
  { name: 'get_thesis', description: 'Read the current proposals and paper trial status for the connected thesis.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'get_selected_evidence', description: 'Read the skipped paper entry the trader selected with Ask why in Arena. Use this first when they ask why an entry skipped or refer to this decision, this skip, or what they selected. Returns the stored reason, rule, window, recorded conditions and the owner-only Arena link.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'get_capital_readiness', description: 'Read the frozen cohort qualification checks and remaining funding prerequisites.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
];

function summarize(report: LabReport) {
  return { market: report.market, tapeId: report.tapeId, commitment: report.commitment, bookMaxAgeMs: report.bookMaxAgeMs,
    windows: report.windows.length, comparableWindows: report.comparableWindows,
    series: report.series.map(({ draft, netPnlUsd, feesUsd, drawdownUsd, closed, flat }) => ({
      reference: labVariantRef(draft), draft, rule: describeLabRule(draft), netPnlUsd, feesUsd, drawdownUsd, closed, flat,
      execution: summarizeLabExecution(report, labVariantRef(draft)) })) };
}

async function call(api: ThesisApi, name: unknown, args: Record<string, unknown>) {
  switch (name) {
    case 'list_paper_experiments':
      if (args.before !== undefined && (!Number.isSafeInteger(args.before) || Number(args.before)<1)) throw Error('Invalid history cursor.');
      return api('/experiments'+(args.before ? '?before='+args.before : ''));
    case 'launch_btc_experiment':
      return api('/experiments',{requestId:args.requestId,experiment:{market:'BTC-PERP',notionalUsd:args.notionalUsd,preset:args.preset,values:args.values,runtimeSha256:args.runtimeSha256}});
    case 'launch_dispersion_experiment':
      return api('/experiments',{requestId:args.requestId,experiment:{market:'SOL-PERP',notionalUsd:args.notionalUsd,limitsBps:args.limitsBps}});
    case 'get_experiment_ledger': {
      if (typeof args.runId !== 'string' || !/^[a-f0-9-]{36}$/.test(args.runId)) throw Error('Choose a continuous run ID.');
      if (args.before !== undefined && (!Number.isSafeInteger(args.before) || Number(args.before)<1)) throw Error('Invalid ledger cursor.');
      const path = '/continuous/'+args.runId;
      if (args.after !== undefined && (!Number.isSafeInteger(args.after) || Number(args.after)<0)) throw Error('Invalid comparison cursor.');
      const [run,ledger] = await Promise.all([api<object>(path+(args.after ? '?after='+args.after : '')),api<object>(path+'/ledger'+(args.before ? '?before='+args.before : ''))]);
      return {...run,...ledger};
    }
    case 'get_phoenix_execution_skill':
      return readFile(new URL(import.meta.resolve('@market-reps/execution/phoenix-skill')), 'utf8');
    case 'get_selected_evidence': return api('/selected-evidence');
    case 'get_phoenix_features':
      if (args.window !== 'recorded' || (args.symbol !== undefined && !isArenaMarket(args.symbol))) {
        throw new Error('Use the recorded window for the thesis market.');
      }
      if (args.roundId !== undefined && typeof args.roundId !== 'string') throw new Error('Choose a completed round ID.');
      return api('/features?window=recorded' + (typeof args.symbol === 'string' ? '&symbol=' + encodeURIComponent(args.symbol) : '') + (args.roundId === undefined ? '' : '&roundId=' + encodeURIComponent(args.roundId)));
    case 'inspect_phoenix_metrics': return api('/metric-inspections', args);
    case 'submit_variant': {
      const { id, version, variants } = await api<Thesis>('/variants', args);
      return { id, version, variants };
    }
    case 'run_paired_replay': {
      const { variants, report } = await api<NonNullable<Thesis['replay']>>('/replay', { roundId: args.roundId });
      return { variants, ...summarize(report) };
    }
    case 'start_frozen_sol_paper': return api('/sol-runs',args);
    case 'get_frozen_sol_runs': return api('/sol-runs');
    case 'start_paper_simulation': return api('/continuous', {reviewedVersion:args.reviewedVersion,preset:args.preset});
    case 'replay_continuous_paper':
      if (typeof args.runId !== 'string' || !/^[a-f0-9-]{36}$/.test(args.runId)) throw Error('Choose a continuous run ID.');
      return api('/continuous/'+args.runId+'/replay',{strategyDigest:args.strategyDigest,useCurrentDrafts:args.useCurrentDrafts});
    case 'get_continuous_paper': return api('/continuous');
    case 'get_capital_readiness': return api('/readiness');
    case 'get_thesis': {
      const { id, title, market, version, notionalUsd, variants, trial, replay } = await api<Thesis>();
      return { id, title, market: market ?? 'SOL-PERP', version, notionalUsd, variants, capitalStatus: 'Paper evidence only',
        replay: replay && summarize(replay.report), trial: trial && { id: trial.id, status: trial.status, variants: trial.variants,
          lockedAt: trial.lockedAt, commitment: trial.commitment, execution: trial.execution,
          report: trial.report && summarize(trial.report), error: trial.error } };
    }
    default: throw new Error('Unknown tool.');
  }
}

type RpcId = string | number | null;
type Message = { jsonrpc?: unknown; id?: RpcId; method?: unknown; params?: { protocolVersion?: string; name?: string; arguments?: Record<string, unknown> } };
const failure = (id: RpcId, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });
const success = (id: RpcId, result: object) => ({ jsonrpc: '2.0', id, result });

export async function handleThesisMcp(body: unknown, api: ThesisApi) {
  const request = body as Message | undefined;
  const candidateId = request?.id;
  const id = typeof candidateId === 'number' || typeof candidateId === 'string' ? candidateId : null;
  if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string' ||
      (candidateId !== undefined && id === null)) {
    return failure(null, -32600, 'Invalid request');
  }
  if (candidateId === undefined) return;
  const { method, params } = request;
  switch (method) {
    case 'initialize': {
      const requested = params?.protocolVersion;
      return success(id, { protocolVersion: requested && thesisMcpProtocols.includes(requested) ? requested : thesisMcpProtocols[0],
        capabilities: { tools: {} }, serverInfo: { name: 'v0cap', version: '0.1.0' },
        instructions: 'For a dispersion comparison with a paper grant use launch_dispersion_experiment. When comparing performance use get_experiment_ledger for the specified run. Use its attribution and reference the matching entry and settlement packets. When the trader asks why an entry was skipped or refers to what they selected in Arena, call get_selected_evidence first. Cite its Arena URL and explain the recorded reason and any recorded observed values and thresholds. If conditions are unavailable, report the saved reason without inferring values or hypothetical fills. For strategy work, read get_phoenix_execution_skill, then the thesis and Phoenix catalog. Inspect coverage and propose named challengers with explicit hypotheses. The owner reviews and locks forward trials in v0cap.' });
    }
    case 'ping': return success(id, {});
    case 'tools/list': return success(id, { tools });
    case 'tools/call':
      try {
        const result = await call(api, params?.name, params?.arguments ?? {});
        return success(id, { content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }] });
      } catch (error) {
        return success(id, { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : 'v0cap request failed.' }] });
      }
    default: return failure(id, -32601, 'Method not found');
  }
}
