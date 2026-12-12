import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, link, unlink, copyFile, chmod } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { document, sha256 } from '@market-reps/execution';
import { predict, publishBlind, criteria, type BlindTerms, type Prediction } from './blind-maker.ts';
import { recordedTerms, scoreRound, summarize, type Score } from './blind-maker-score.ts';
import { readPilotExpiry, scoreExpiredPlacement } from './pilot-expiry.ts';

const [action, folder, destination, ...extra] = process.argv.slice(2);
assert.ok(folder && !extra.length, 'Use export <round> <public-folder>, seal <public-folder>, reveal <round> <public-folder>, or report <wallet-folder>.');

async function copyTape(source: string, target: string) {
  const temp = target + '.' + randomUUID();
  await copyFile(source, temp);
  try {
    await chmod(temp, 0o600);
    try { await link(temp, target); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      assert.ok((await readFile(temp)).equals(await readFile(target)), 'Export differs from existing public tape.');
    }
  } finally { await unlink(temp); }
}

async function checkPrediction(terms: BlindTerms, path: string, tape: string) {
  const bytes = await readFile(path, 'utf8');
  const sealed = JSON.parse(bytes) as { sha256: string; prediction: Prediction };
  assert.equal(bytes, document(sealed));
  assert.equal(sealed.sha256, sha256(document(sealed.prediction)));
  assert.deepEqual(sealed.prediction, await predict(terms, tape), 'The sealed prediction differs from the approved terms or public tape.');
  return sealed;
}

if (action === 'export' && destination) {
  const { terms } = await recordedTerms(folder);
  await mkdir(destination, { recursive: true, mode: 0o700 });
  for (const name of ['book.ndjson', 'fills.ndjson']) await copyTape(join(folder, terms.capture, name), join(destination, name));
  await publishBlind(join(destination, 'terms.json'), terms);
  console.log(terms.cohort, terms.signature);
} else if (action === 'seal' && !destination) {
  const terms: BlindTerms = JSON.parse(await readFile(join(folder, 'terms.json'), 'utf8'));
  const prediction = await predict(terms, folder);
  const digest = sha256(document(prediction));
  await publishBlind(join(folder, 'prediction.json'), { sha256: digest, prediction });
  console.log(digest);
} else if (action === 'reveal' && destination) {
  const { terms } = await recordedTerms(folder);
  const sealed = await checkPrediction(terms, join(destination, 'prediction.json'), join(folder, terms.capture));
  await publishBlind(join(folder, 'blind-prediction.json'), sealed);
  const expiry = await readPilotExpiry(folder);
  const result = expiry ? scoreExpiredPlacement(sealed.prediction, expiry) : await scoreRound(folder, sealed.prediction);
  await publishBlind(join(folder, 'blind-score.json'), result);
  console.log(document(result).trimEnd());
} else if (action === 'report' && !destination) {
  const dirs = (await readdir(folder, { withFileTypes: true })).filter(d => d.isDirectory() && /^round-([2-9]|[1-9]\d+)$/.test(d.name));
  const scores: Score[] = [];
  const pending: string[] = [];
  for (const dir of [folder, ...dirs.map(d => join(folder, d.name))]) {
    let raw: string;
    try { raw = await readFile(join(dir, 'blind-score.json'), 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; pending.push(dir); continue; }
    const { terms } = await recordedTerms(dir);
    const sealed = await checkPrediction(terms, join(dir, 'blind-prediction.json'), join(dir, terms.capture));
    const expiry = await readPilotExpiry(dir);
    const verified = expiry ? scoreExpiredPlacement(sealed.prediction, expiry) : await scoreRound(dir, sealed.prediction);
    assert.equal(document(verified), raw);
    scores.push(verified);
  }
  const prospective = summarize(scores.filter(s => s.cohort === 'prospective'));
  console.log(document({ criteria, pending, ready: !pending.length && prospective.results.some(m => m.passes),
    prospective, development: summarize(scores.filter(s => s.cohort === 'development')) }).trimEnd());
} else {
  throw new Error('Invalid blind scorer command or arguments.');
}
