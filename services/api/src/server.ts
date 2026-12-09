import { readFile } from 'node:fs/promises';
import Fastify from 'fastify';
import type { ComparisonRequest, Observation } from '@market-reps/arena-contract';
import { compare } from './decision.ts';
import { observeMarket, prepareObservation } from './market.ts';

const recorded = prepareObservation(JSON.parse(await readFile(new URL('../replay.json', import.meta.url), 'utf8')));
const recent = new Map<string, Observation>();
const maxLiveObservations = 64;
let latest: Observation | undefined;
let inFlight: Promise<Observation> | undefined;

async function liveObservation() {
  if (latest && Date.now() - latest.capturedAt < 5_000) return latest;
  inFlight ??= observeMarket().then(observation => {
    latest = observation;
    recent.set(observation.id, observation);
    const oldest = recent.keys().next().value;
    if (recent.size > maxLiveObservations && oldest) recent.delete(oldest);
    return observation;
  }).finally(() => { inFlight = undefined; });
  return inFlight;
}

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

const app = Fastify({
  logger: true,
  bodyLimit: 4_096,
  requestTimeout: 10_000,
  keepAliveTimeout: 60_000,
  ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
});

app.addHook('onRequest', async (_request, reply) => {
  reply.headers({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
});

app.get('/api/health', async () => ({ status: 'ok' }));
app.get('/replay.json', async () => recorded);
app.get('/api/live', async (request, reply) => {
  try {
    return await liveObservation();
  } catch (error) {
    request.log.warn({ err: error }, 'Could not load market observation');
    return reply.code(503).send({ error: 'Live data is unavailable.' });
  }
});

app.post<{ Body: ComparisonRequest }>('/api/compare', { schema: comparisonSchema }, async (request, reply) => {
  const { observationId, setup } = request.body;
  const observed = observationId === recorded.id ? recorded : recent.get(observationId);
  if (!observed) return reply.code(404).send({ error: 'This observation has expired. Load a new snapshot and try again.' });
  return compare(observed, setup);
});

const address = new URL(`http://${process.env.MARKET_REPS_API_ADDR || '127.0.0.1:8080'}`);
await app.listen({ host: address.hostname.replace(/^\[|\]$/g, ''), port: Number(address.port || 80) });
