import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { capturePhoenixFunding } from './phoenix-funding-tape.ts';
import { rebuildPaperRun, reconcilePaperRunLedger } from './paper-run-ledger.ts';
import { runSealedReplay, sealReplay } from './replay-seal.ts';
import { openTheses } from './thesis-store.ts';

const usage = `Usage:
  npm run replay:sealed -- funding <from-utc-ms> <through-utc-ms> <new-funding-file>
  npm run replay:sealed -- reconcile <thesis-id> <round-id> <recorded-funding-file>
  npm run replay:sealed -- seal <tape-folder> <archived-round.json> <rule-family-or-draft:id> <new-bundle-folder> [--funding <funding-file>]
  npm run replay:sealed -- run <bundle-folder> <expected-manifest-sha256> <new-output-folder>`;

try {
  const { positionals: [command, ...args], values } = parseArgs({ allowPositionals: true, options: { funding: { type: 'string' }, help: { type: 'boolean' } } });
  const root = process.env.INIT_CWD || process.cwd();
  const path = (value: string) => resolve(root, value);
  if (values.help) console.log(usage);
  else if (command === 'funding' && args.length === 3 && !values.funding) {
    const [from, through, output] = args;
    await capturePhoenixFunding(Number(from), Number(through), path(output));
    console.log(path(output));
  } else if (command === 'reconcile' && args.length === 3 && !values.funding) {
    const [thesisId, roundId, fundingFile] = args;
    const directory = path(process.env.V0CAP_THESIS_DIR || '.market-reps/theses');
    const store = openTheses(directory);
    const record = store.get(thesisId);
    const round = record && store.completedTrials(record.thesis).find(trial => trial.id === roundId);
    if (!record || !round) throw new Error('The completed thesis round is unavailable.');
    let ledger = store.paperRun(thesisId, round);
    if (!ledger) {
      ledger = await rebuildPaperRun(join(directory, 'tapes', round.id), round);
      store.savePaperRun(thesisId, round, ledger);
    }
    const result = await reconcilePaperRunLedger(round, ledger, await readFile(path(fundingFile), 'utf8'));
    const latest = store.get(thesisId);
    if (!latest) throw new Error('The thesis no longer exists.');
    if (store.saveRunFunding(thesisId, round, ledger, result)) {
      store.change(thesisId, () => 'Phoenix funding reconciled against the saved paper run ledger.');
    }
    console.log(JSON.stringify({ trialId: round.id, evidenceId: result.evidence.evidenceId, variants: result.evidence.variants.length }));
  } else if (command === 'seal' && args.length === 4) {
    const [tape, round, kind, output] = args;
    console.log(JSON.stringify(await sealReplay(path(tape), path(round), kind, path(output), values.funding && path(values.funding)), null, 2));
  } else if (command === 'run' && args.length === 3 && !values.funding) {
    const [bundle, manifestSha256, output] = args;
    console.log(JSON.stringify(await runSealedReplay(path(bundle), manifestSha256, path(output)), null, 2));
  } else throw new Error(usage);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Sealed replay failed.');
  process.exitCode = 1;
}
