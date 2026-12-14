import { statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { archivePaperHistory, expandPaperHistory, paperHotWindowMs } from '../paper-archive.ts';

const [mode, directory] = process.argv.slice(2);
if (!directory || !['archive', 'expand'].includes(mode) || process.argv.length !== 4)
  throw new Error('Usage: paper-history <archive|expand> <paper-data-directory>');
const path = join(directory, 'continuous.sqlite');
if (!statSync(path).isFile()) throw new Error('Expected an existing paper ledger.');
const leader = new DatabaseSync(join(directory, 'continuous-worker.sqlite'));
try {
  leader.exec('BEGIN IMMEDIATE');
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA synchronous=FULL');
    console.log(JSON.stringify(mode === 'archive' ? archivePaperHistory(db,Date.now() - paperHotWindowMs) : expandPaperHistory(db)));
  } finally {
    db.close();
  }
} finally {
  leader.close();
}
