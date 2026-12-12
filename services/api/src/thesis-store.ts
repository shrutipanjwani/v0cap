import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { linkSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ArenaMarket, DevnetReleaseTerms, FundedRound, SelectedSkip, Thesis, ThesisTrial } from '@market-reps/arena-contract';
import { matchesFundedRound } from './funded-round.ts';
type Record = { owner: string; agent?: { hash: string; expiresAt: number; selection?: { id: string; origin: string } }; thesis: Thesis; reviewedRoundId?: string;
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

  const fundedPath = (thesisId: string, trialId: string) => join(directory, 'accounting', thesisId, trialId + '.json');
  function fundedRound(thesisId: string, trial: ThesisTrial) {
    try {
      const { evidence, fundingRaw } = JSON.parse(readFileSync(fundedPath(thesisId, trial.id), 'utf8')) as { evidence: FundedRound; fundingRaw: string };
      if (!evidence || !Array.isArray(evidence.variants) || typeof fundingRaw !== 'string') return;
      return matchesFundedRound(trial, evidence) && digest(fundingRaw) === evidence.fundingSourceSha256 ? evidence : undefined;
    } catch (error) {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
  }

  function saveFundedRound(thesisId: string, trial: ThesisTrial, result: { evidence: FundedRound; fundingRaw: string }) {
    if (!matchesFundedRound(trial, result.evidence) || digest(result.fundingRaw) !== result.evidence.fundingSourceSha256) {
      throw new Error('Funded evidence does not match the locked round.');
    }
    const file = fundedPath(thesisId, trial.id);
    mkdirSync(join(directory, 'accounting', thesisId), { recursive: true, mode: 0o700 });
    const temporary = file + '.' + randomUUID();
    writeFileSync(temporary, JSON.stringify(result), { flag: 'wx', mode: 0o600, flush: true });
    try {
      linkSync(temporary, file);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || fundedRound(thesisId, trial)?.evidenceId !== result.evidence.evidenceId) throw error;
      return false;
    } finally {
      unlinkSync(temporary);
    }
  }

  const replayBaselinePath = (thesis: Thesis, trial: ThesisTrial) => join(directory, 'replay-baselines', thesis.id, trial.id + '.json');

  function replayBaseline(thesis: Thesis, trial: ThesisTrial): Thesis['replay'] {
    try {
      return JSON.parse(readFileSync(replayBaselinePath(thesis, trial), 'utf8')) as NonNullable<Thesis['replay']>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const replay = thesis.replay;
      if (replay && replay.report.lockedAt <= trial.lockedAt && replay.report.tapeId !== trial.report?.tapeId) return replay;
    }
  }

  function preserveReplayBaseline(thesis: Thesis, trial: ThesisTrial) {
    const baseline = replayBaseline(thesis, trial);
    if (!baseline) return;
    const file = replayBaselinePath(thesis, trial);
    mkdirSync(join(directory, 'replay-baselines', thesis.id), { recursive: true, mode: 0o700 });
    const temporary = file + '.' + randomUUID();
    writeFileSync(temporary, JSON.stringify(baseline), { flag: 'wx', mode: 0o600, flush: true });
    try { linkSync(temporary, file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    finally { unlinkSync(temporary); }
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
    ids: () => readdirSync(directory).filter(file => /^[a-f0-9-]{36}\.json$/.test(file)).map(file => file.slice(0, -5)),
    get,
    update,
    archive,
    completedTrials,
    fundedRound,
    saveFundedRound,
    replayBaseline,
    preserveReplayBaseline,
    selectedSkip(thesisId: string, id: string) {
      if (!/^[a-f0-9]{64}$/.test(id)) return;
      try {
        const { id: storedId, ...payload } = JSON.parse(readFileSync(join(directory, 'selected-skips', thesisId, id + '.json'), 'utf8')) as SelectedSkip;
        if (storedId === id && digest(JSON.stringify(payload)) === id) return { id, ...payload } satisfies SelectedSkip;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    },
    selectSkip(record: Record, payload: Omit<SelectedSkip, 'id'>, origin: string) {
      if (!record.agent || record.agent.expiresAt <= Date.now()) return;
      const id = digest(JSON.stringify(payload));
      const receipt: SelectedSkip = { id, ...payload };
      const folder = join(directory, 'selected-skips', record.thesis.id);
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      writeAtomic(join(folder, id + '.json'), receipt);
      record.agent.selection = { id, origin };
      save(record);
      return receipt;
    },
    clearSelectedSkip(record: Record, id: string) {
      if (record.agent?.selection?.id !== id) return false;
      delete record.agent.selection;
      save(record);
      return true;
    },
    reviewRound(record: Record, roundId: string) {
      record.reviewedRoundId = roundId;
      save(record);
    },
    create(title: string, notionalUsd: number, variants: Thesis['variants'] = [], market: ArenaMarket = 'SOL-PERP') {
      const id = randomUUID();
      const token = credential();
      const record: Record = { owner: digest(token), thesis: { id, title, market, notionalUsd, version: 0, variants, updates: [] } };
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
    revokeAgent(record: Record) {
      delete record.agent;
      save(record);
    },
  };
}
