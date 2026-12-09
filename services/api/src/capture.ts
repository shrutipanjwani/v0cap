import { writeFile } from 'node:fs/promises';
import { observeMarket } from './market.ts';

const path = process.argv[2];
if (!path) throw new Error('Provide the output path for the recording.');

const observation = await observeMarket();
await writeFile(path, `${JSON.stringify(observation)}\n`, { flag: 'wx' });
console.log(`Captured Phoenix slot ${observation.book.slot} at ${new Date(observation.capturedAt).toISOString()}.`);
