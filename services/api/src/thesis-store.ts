import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DevnetReleaseTerms, Thesis, ThesisTrial } from '@market-reps/arena-contract';
type Record = { owner: string; agent?: { hash: string; expiresAt: number }; thesis: Thesis;
  devnetReleaseApproval?: { terms: DevnetReleaseTerms; approvedAt: number; signature: string } };
const digest = (secret: string) => createHash('sha256').update(secret).digest('hex');
const credential = () => randomBytes(32).toString('base64url');

function writeAtomic(file: string, value: unknown) {
  const temp = file + '.' + randomUUID();
  writeFileSync(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600, flush: true });
  renameSync(temp, file);
}

export function openTheses(directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });

  function save(record: Record) {
    writeAtomic(join(directory, record.thesis.id + '.json'), record);
  }

  function archive(thesis: Thesis, trial: ThesisTrial) {
    if (trial.status !== 'complete' || !trial.report) return;
    const folder = join(directory, 'completed', thesis.id);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const file = join(folder, trial.id + '.json');
    try {
      if (readFileSync(file, 'utf8') !== JSON.stringify(trial)) throw new Error('A completed trial already has different evidence.');
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    writeAtomic(file, trial);
  }

  function completedTrials(thesis: Thesis) {
    const folder = join(directory, 'completed', thesis.id);
    let files: string[] = [];
    try { files = readdirSync(folder); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const trials = new Map<string, ThesisTrial>();
    for (const file of files) {
      if (!/^[a-f0-9-]{36}\.json$/.test(file)) continue;
      const trial = JSON.parse(readFileSync(join(folder, file), 'utf8')) as ThesisTrial;
      if (file === trial.id + '.json' && trial.status === 'complete') trials.set(trial.id, trial);
    }
    for (const trial of [thesis.previousTrial, thesis.trial]) {
      if (trial?.status === 'complete') trials.set(trial.id, trial);
    }
    return [...trials.values()];
  }

  function get(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) return;
    try { return JSON.parse(readFileSync(join(directory, id + '.json'), 'utf8')) as Record; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }

  function update(record: Record, message: string) {
    const { thesis } = record;
    thesis.version++;
    thesis.updates = [...thesis.updates.slice(-49), { version: thesis.version, at: Date.now(), message }];
    save(record);
    return thesis;
  }

  return {
    get,
    update,
    archive,
    completedTrials,
    create(title: string, notionalUsd: number) {
      const id = randomUUID();
      const token = credential();
      const record: Record = { owner: digest(token), thesis: { id, title, notionalUsd, version: 0, variants: [], updates: [] } };
      return { thesis: update(record, 'Thesis saved.'), token };
    },
    authenticate(id: string, authorization: string | undefined) {
      const record = get(id);
      const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization ?? '')?.[1];
      if (!record || !token) return;
      const hash = Buffer.from(digest(token), 'hex');
      if (timingSafeEqual(hash, Buffer.from(record.owner, 'hex'))) return { role: 'owner' as const, record };
      if (record.agent && Date.now() < record.agent.expiresAt && timingSafeEqual(hash, Buffer.from(record.agent.hash, 'hex'))) {
        return { role: 'agent' as const, record };
      }
    },
    issueAgent(record: Record) {
      const token = credential();
      const expiresAt = Date.now() + 3_600_000;
      record.agent = { hash: digest(token), expiresAt };
      save(record);
      return { token, expiresAt };
    },
  };
}
