import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { labSignals, starterLabKinds } from '@market-reps/arena-contract';
import type { LabDraft, LabKind, LabReport } from '@market-reps/arena-contract';
import type { FastifyInstance } from 'fastify';
import { loadStrategyLab, parsePerpStrategySpec } from './strategy-evaluation.ts';

const lockTtlMs = 30 * 60_000;

export function validateLabDrafts(value: unknown): LabDraft[] {
  if (!Array.isArray(value) || value.length !== starterLabKinds.length) throw new Error('Review one draft for each of the five starter rules.');
  const seen = new Set<LabKind>();
  return value.map((draft: LabDraft) => {
    if (!draft || typeof draft !== 'object' || Object.keys(draft).length !== 2 || !starterLabKinds.some(kind => kind === draft.kind) || seen.has(draft.kind)) {
      throw new Error('Use each supported strategy rule once.');
    }
    const rule = labSignals[draft.kind];
    if (!Number.isFinite(draft.threshold) || draft.threshold < rule.min || draft.threshold > rule.max) {
      throw new Error(`${rule.name} needs a threshold from ${rule.min} to ${rule.max}.`);
    }
    seen.add(draft.kind);
    return { kind: draft.kind, threshold: draft.threshold };
  });
}

export async function registerStrategyLab(app: FastifyInstance) {
  const path = process.env.MARKET_REPS_LAB_TAPE || fileURLToPath(new URL('../../../.market-reps/strategy/sol-perp-live-01', import.meta.url));
  const spec = parsePerpStrategySpec(JSON.parse(await readFile(new URL('../perp-strategy-example.json', import.meta.url), 'utf8')));
  const example = JSON.parse(await readFile(new URL('../fixtures/sol-strategy-lab-example.json', import.meta.url), 'utf8')) as LabReport;
  let source: ReturnType<typeof loadStrategyLab> | undefined;
  function replaySource() {
    return source ??= loadStrategyLab(path, spec).catch(error => { source = undefined; throw error; });
  }

  const locks = new Map<string, { drafts: LabDraft[]; commitment: string; lockedAt: number; tapeId: string }>();
  app.get('/api/lab/example', async () => example);
  app.post<{ Body: { drafts?: unknown } }>('/api/lab/lock', async (request, reply) => {
    let drafts: LabDraft[];
    try { drafts = validateLabDrafts(request.body?.drafts); }
    catch (error) { return reply.code(400).send({ error: error instanceof Error ? error.message : 'Invalid strategy drafts.' }); }
    const replay = await replaySource().catch(() => undefined);
    if (!replay) return reply.code(503).send({ error: 'The local Lab replay tape is unavailable.' });
    const lockedAt = Date.now();
    for (const [key, lock] of locks) if (lockedAt - lock.lockedAt >= lockTtlMs) locks.delete(key);
    if (locks.size >= 128) return reply.code(429).send({ error: 'The local Lab has reached its active lock limit.' });
    const id = randomUUID();
    const { tapeId } = replay;
    const commitment = createHash('sha256').update(JSON.stringify({ protocol: example.protocol, tapeId, spec, drafts, id })).digest('hex');
    locks.set(id, { drafts, commitment, lockedAt, tapeId });
    return { id, commitment, tapeId, lockedAt };
  });
  app.post<{ Body: { id?: string } }>('/api/lab/replay', async (request, reply) => {
    const id = request.body?.id;
    const lock = typeof id === 'string' ? locks.get(id) : undefined;
    if (!lock || Date.now() - lock.lockedAt >= lockTtlMs) return reply.code(409).send({ error: 'Lock the reviewed drafts before replaying.' });
    const replay = await replaySource().catch(() => undefined);
    if (!replay || replay.tapeId !== lock.tapeId) return reply.code(503).send({ error: 'The locked Lab replay tape is unavailable.' });
    return replay.evaluate(lock.drafts, lock.commitment, lock.lockedAt);
  });
}
