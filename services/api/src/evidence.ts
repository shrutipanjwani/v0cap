import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Observation } from '@market-reps/arena-contract';

export function openEvidenceStore() {
  const path = process.env.MARKET_REPS_EVIDENCE_DB || resolve('.market-reps', 'evidence.sqlite');
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 1000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS market_observations (
      id TEXT PRIMARY KEY,
      payload TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS live_capture_budget (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      utc_day INTEGER NOT NULL,
      attempts INTEGER NOT NULL,
      last_attempt INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS forward_capture_lease (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      owner TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    ) STRICT;
  `);
  const insert = db.prepare('INSERT INTO market_observations (id, payload) VALUES (?, ?) ON CONFLICT(id) DO NOTHING');
  const find = db.prepare('SELECT payload FROM market_observations WHERE id = ?');
  const reserveCapture = db.prepare(`
    INSERT INTO live_capture_budget VALUES (1, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      utc_day = excluded.utc_day,
      attempts = CASE WHEN live_capture_budget.utc_day = excluded.utc_day THEN live_capture_budget.attempts + excluded.attempts ELSE excluded.attempts END,
      last_attempt = excluded.last_attempt
    WHERE excluded.last_attempt - live_capture_budget.last_attempt >= ?
      AND (live_capture_budget.utc_day < excluded.utc_day OR live_capture_budget.attempts + excluded.attempts <= ?)
  `);
  const readBudget = db.prepare('SELECT utc_day, attempts, last_attempt FROM live_capture_budget WHERE id = 1');
  const claimForwardCapture = db.prepare(`
    INSERT INTO forward_capture_lease VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at
    WHERE forward_capture_lease.expires_at <= ?
  `);
  const releaseForwardCapture = db.prepare('DELETE FROM forward_capture_lease WHERE id = 1 AND owner = ?');
  const findForwardCapture = db.prepare('SELECT owner FROM forward_capture_lease WHERE id = 1 AND owner = ? AND expires_at > ?');

  return {
    record(observation: Observation) {
      const payload = JSON.stringify(observation);
      const result = insert.run(observation.id, payload);
      if (result.changes === 0 && find.get(observation.id)?.payload !== payload) {
        throw new Error('An observation already exists with different evidence.');
      }
    },
    get(id: string): Observation | undefined {
      const row = find.get(id);
      return typeof row?.payload === 'string' ? JSON.parse(row.payload) as Observation : undefined;
    },
    reserveLiveCapture(now: number, minimumIntervalMs: number, dailyLimit: number, attempts = 1) {
      const dayMs = 86_400_000;
      const day = Math.floor(now / dayMs);
      if (attempts > dailyLimit) return { dailyLimitReached: true, retryAfter: Math.ceil(((day + 1) * dayMs - now) / 1_000) };
      if (Number(reserveCapture.run(day, attempts, now, minimumIntervalMs, dailyLimit).changes) > 0) return null;

      const budget = readBudget.get();
      const dailyLimitReached = Number(budget?.utc_day) >= day && Number(budget?.attempts) + attempts > dailyLimit;
      const nextAttempt = Math.max(Number(budget?.last_attempt) + minimumIntervalMs, dailyLimitReached ? (day + 1) * dayMs : now);
      return { dailyLimitReached, retryAfter: Math.max(1, Math.ceil((nextAttempt - now) / 1_000)) };
    },
    claimForwardCapture(owner: string, now: number, expiresAt: number) {
      return Number(claimForwardCapture.run(owner, expiresAt, now).changes) === 1;
    },
    hasForwardCapture(owner: string, now: number) {
      return findForwardCapture.get(owner, now) !== undefined;
    },
    releaseForwardCapture(owner: string) {
      releaseForwardCapture.run(owner);
    },
    close() {
      db.close();
    },
  };
}
