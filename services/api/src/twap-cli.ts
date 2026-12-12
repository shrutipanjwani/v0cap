import { writeFile } from 'node:fs/promises';
import { comparePaperSchedules, loadExecutionExperiment } from './twap-comparison.ts';

const [folder, database, output, count = '5', steps = 'Infinity', reference = 'momentum'] = process.argv.slice(2);
if (!folder || !database || !output || !(steps === 'Infinity' || /^\d+$/.test(steps)))
  throw new Error('Usage: paper:twap ROUND_DIRECTORY DATABASE REPORT_JSON [SLICES] [MAX_NEW_SLICES] [STRATEGY_REFERENCE]');
const result = comparePaperSchedules(await loadExecutionExperiment(folder, reference), database, Number(count), Number(steps));
await writeFile(output, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ completedSlices: result.twap.ledger.length, complete: result.twap.complete, ledgerHash: result.twap.ledgerHash,
  immediateShortfallUsd: result.immediate.shortfallUsd, twapShortfallUsd: result.twap.shortfallUsd }));
