import { readFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { document } from '@market-reps/execution';
import type { RunnerSpec } from '@market-reps/execution/phoenix';
import { runnerPresets, runnerTape, runPaperStrategy } from './strategy-runners.ts';

const [choice, folder, path='.market-reps/runner-studies/paper.sqlite', budget, output] = process.argv.slice(2);
if (!choice) throw new Error('Choose grid, ema, rsi or a runner JSON file. Optional arguments: archive|demo database maxNewPackets summary|report.');
const spec: RunnerSpec = Object.hasOwn(runnerPresets,choice) ? runnerPresets[choice as keyof typeof runnerPresets] : JSON.parse(await readFile(choice,'utf8'));
const tape=await runnerTape(folder==='demo'?undefined:folder);
await mkdir(dirname(path),{recursive:true,mode:0o700});
const {trace,...result}=runPaperStrategy(tape,spec,path,budget===undefined?Infinity:Number(budget));
console.log(document(output==='report'?{...result,trace}:result).trimEnd());
