import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import type { ComparisonRequest, ComparisonResult, ExecutionReplayReport, ForwardTrialSummary, Observation, OrderReviewRequest, OrderSimulationRequest, PerpForwardSummary, StrategyReplayReport } from '@market-reps/arena-contract';
import { compare } from './decision.ts';
import { openEvidenceStore } from './evidence.ts';
import { defaultReplaySetup, readRecordedReplayRules, replayFills } from './fill-replay.ts';
import { observeMarket, prepareObservation } from './market.ts';
import { OrderReviewError, reviewOrder } from './order-review.ts';
import { simulateOrder } from './order-transaction.ts';
import { registerTerminalGraph } from './terminal-graph.ts';
import { registerPaperRunners } from './public-runners.ts';
import { registerPublicExecutionStudy } from './public-twap.ts';
import { registerStrategyLab } from './strategy-lab.ts';
import { registerTheses } from './thesis.ts';

const recorded = prepareObservation(JSON.parse(await readFile(new URL('../replay.json', import.meta.url), 'utf8')));
const executionTape = new URL('../fixtures/sol-perp-execution.ndjson', import.meta.url);
const strategyExample: StrategyReplayReport = JSON.parse(await readFile(new URL('../fixtures/sol-flow-example.json', import.meta.url), 'utf8'));
const forwardExample: ForwardTrialSummary[] = JSON.parse(await readFile(new URL('../fixtures/sol-forward-example.json', import.meta.url), 'utf8'));
const perpForwardExample: PerpForwardSummary = JSON.parse(await readFile(new URL('../fixtures/sol-perp-forward-example.json', import.meta.url), 'utf8'));
const dailyLiveCaptures = Number(process.env.MARKET_REPS_DAILY_LIVE_CAPTURES || 120);
if (!Number.isSafeInteger(dailyLiveCaptures) || dailyLiveCaptures < 1) {
  throw new Error('MARKET_REPS_DAILY_LIVE_CAPTURES must be a positive integer.');
}
const evidence = openEvidenceStore();
evidence.record(recorded);
let latest: Observation | undefined;
let inFlight: Promise<Observation> | undefined;
let executionReplay: Promise<ExecutionReplayReport> | undefined;

const comparisonSchema = {
  body: {
    type: 'object', additionalProperties: false, required: ['observationId', 'setup'],
    properties: {
      observationId: { type: 'string', minLength: 1 },
      setup: {
        type: 'object', additionalProperties: false, required: ['notional', 'capBps', 'confirmationBps'],
        properties: {
          notional: { type: 'number', minimum: 10, maximum: 1_000_000 },
          capBps: { type: 'number', minimum: 0, maximum: 100 },
          confirmationBps: { type: 'number', minimum: 0, maximum: 100 },
        },
      },
    },
  },
};

const orderReviewSchema = {
  body: {
    ...comparisonSchema.body,
    required: [...comparisonSchema.body.required, 'variant'],
    properties: { ...comparisonSchema.body.properties, variant: { type: 'string', enum: ['baseline', 'challenger'] } },
  },
};

const orderSimulationSchema = {
  body: {
    ...orderReviewSchema.body,
    required: [...orderReviewSchema.body.required, 'reviewId', 'authority'],
    properties: {
      ...orderReviewSchema.body.properties,
      reviewId: { type: 'string', pattern: '^[a-f0-9]{64}$' },
      authority: { type: 'string', minLength: 32, maxLength: 44 },
    },
  },
};

const app = Fastify({
  logger: { serializers: { req: request => ({ method: request.method, url: request.url?.split('?')[0] }) } },
  bodyLimit: 4_096,
  requestTimeout: 10_000,
  keepAliveTimeout: 60_000,
  ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
});

app.addHook('onRequest', async (_request, reply) => {
  reply.headers({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
});
app.addHook('onClose', async () => evidence.close());

app.get('/api/health', async () => ({ status: 'ok' }));
app.get('/replay.json', async () => recorded);
app.get('/api/strategy-example', async () => strategyExample);
app.get('/api/forward-example', async () => forwardExample);
app.get('/api/perp-forward-example', async () => perpForwardExample);
registerTerminalGraph(app);
registerPublicExecutionStudy(app);
registerPaperRunners(app);
await registerStrategyLab(app);
await registerTheses(app, evidence);
app.get<{ Querystring: { notional?: string } }>('/api/execution-replay', {
  schema: { querystring: { type: 'object', additionalProperties: false, properties: {
    notional: { type: 'string', maxLength: 17, pattern: '^[0-9]+(\\.[0-9]{1,6})?$' },
  } } },
}, async (request, reply) => {
  const notionalUsd = request.query.notional === undefined ? defaultReplaySetup.notionalUsd : Number(request.query.notional);
  const calculate = () => readRecordedReplayRules().then(rules => replayFills(fileURLToPath(executionTape), { ...defaultReplaySetup, notionalUsd }, rules));
  const replay = notionalUsd === defaultReplaySetup.notionalUsd ? executionReplay ??= calculate() : calculate();
  try {
    return await replay;
  } catch (error) {
    if (executionReplay === replay) executionReplay = undefined;
    if (error instanceof RangeError) return reply.code(422).send({ error: error.message });
    request.log.error({ err: error }, 'Could not replay the recorded Phoenix tape');
    return reply.code(503).send({ error: 'The recorded execution replay is unavailable.' });
  }
});
app.get('/api/execution-replay/tape', async (_request, reply) => reply
  .type('application/x-ndjson')
  .header('Content-Disposition', 'attachment; filename="sol-perp-execution.ndjson"')
  .send(createReadStream(executionTape)));
app.get<{ Params: { id: string } }>('/api/observations/:id', async (request, reply) => {
  const observation = evidence.get(request.params.id);
  if (!observation) return reply.code(404).send({ error: 'This market observation is unavailable.' });
  return observation;
});
app.get('/api/live', async (request, reply) => {
  const now = Date.now();
  if (latest && now - latest.capturedAt < 10_000) return latest;
  try {
    if (!inFlight) {
      const limit = evidence.reserveLiveCapture(now, 15_000, dailyLiveCaptures);
      if (limit) {
        const error = limit.dailyLimitReached
          ? 'The daily live data budget is used up. Use the recorded example for now.'
          : `Live data can refresh again in ${limit.retryAfter}s.`;
        return reply.header('Retry-After', limit.retryAfter).code(429).send({ error });
      }
      inFlight = observeMarket().then(observation => {
        evidence.record(observation);
        latest = observation;
        return observation;
      }).finally(() => { inFlight = undefined; });
    }
    return await inFlight;
  } catch (error) {
    request.log.warn({ err: error }, 'Could not load market observation');
    return reply.code(503).send({ error: 'Live data is unavailable.' });
  }
});

app.post<{ Body: ComparisonRequest }>('/api/compare', { schema: comparisonSchema }, async (request, reply) => {
  const { observationId, setup } = request.body;
  const observed = evidence.get(observationId);
  if (!observed) return reply.code(404).send({ error: 'This observation is unavailable. Load a snapshot and try again.' });
  return { ...compare(observed, setup), evidenceId: observed.id, evaluator: 'sol-entry-v1' } satisfies ComparisonResult;
});

app.post<{ Body: OrderReviewRequest }>('/api/order-review', { schema: orderReviewSchema }, async (request, reply) => {
  const fromReplay = request.body.observationId === recorded.id;
  const observation = evidence.get(request.body.observationId);
  if (!observation) return reply.code(404).send({ error: 'This observation is unavailable. Load a snapshot.' });
  try {
    return (await reviewOrder(observation, request.body, fromReplay)).review;
  } catch (error) {
    if (error instanceof OrderReviewError) return reply.code(error.statusCode).send({ error: error.message });
    request.log.warn('Order review could not load Phoenix market metadata');
    return reply.code(503).send({ error: 'Phoenix order review is unavailable. Try again.' });
  }
});

app.post<{ Body: OrderSimulationRequest }>('/api/order-review/simulate', { schema: orderSimulationSchema }, async (request, reply) => {
  if (request.body.observationId === recorded.id) {
    return reply.code(409).send({ error: 'Load a live snapshot to simulate with a wallet.' });
  }
  const observation = evidence.get(request.body.observationId);
  if (!observation) return reply.code(404).send({ error: 'This observation is unavailable. Load a snapshot.' });
  try {
    return await simulateOrder(observation, request.body);
  } catch (error) {
    if (error instanceof OrderReviewError) return reply.code(error.statusCode).send({ error: error.message });
    request.log.warn('Phoenix order simulation failed before signing');
    return reply.code(503).send({ error: 'The Solana simulation is unavailable. Refresh the market and try again.' });
  }
});

const address = new URL(`http://${process.env.MARKET_REPS_API_ADDR || '127.0.0.1:8080'}`);
await app.listen({ host: address.hostname.replace(/^\[|\]$/g, ''), port: Number(address.port || 80) });

let shutdown: Promise<void> | undefined;
function shutdownApi() {
  shutdown ??= app.close().catch(error => {
    app.log.error({err:error}, 'Failed to close the API cleanly');
    process.exitCode = 1;
  });
}
process.once('SIGINT', shutdownApi);
process.once('SIGTERM', shutdownApi);
