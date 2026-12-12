import { fileURLToPath } from 'node:url';
import { mkdir, readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { comparePaperSchedules, type loadExecutionExperiment } from './twap-comparison.ts';

export function registerPublicExecutionStudy(app: FastifyInstance) {
  type Experiment = Awaited<ReturnType<typeof loadExecutionExperiment>>;
  let example: Promise<Experiment> | undefined;
  app.post<{ Body: { slices: number } }>('/api/paper/compare-execution', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['slices'],
      properties: { slices: { type: 'integer', minimum: 2, maximum: 30 } } } },
  }, async ({ body }) => {
    example ??= readFile(new URL('../fixtures/btc-execution.json.gz', import.meta.url))
      .then(bytes => JSON.parse(gunzipSync(bytes).toString()) as Experiment)
      .catch(error => { example = undefined; throw error; });
    const folder = new URL('../../../.market-reps/public-execution/', import.meta.url);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    return comparePaperSchedules(await example, fileURLToPath(new URL('paper.sqlite', folder)), body.slices);
  });
}
