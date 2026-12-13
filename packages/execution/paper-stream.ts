import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { document } from './artifacts.ts';
import { capturePhoenixPaperRound } from './phoenix/paper-capture.ts';
import { lockFile, tapeFile, paperArtifacts, readVerifiedPaperRound } from './phoenix/paper-archive.ts';
const write = (file: string, contents: string) => writeFile(file, contents, { flag: 'wx', mode: 0o600, flush: true });

async function createDirectory(path: string) {
  await mkdir(dirname(path), { recursive: true });
  await mkdir(path, { mode: 0o700 });
}

async function replay(source: string, output: string) {
  const { raw, input, result } = await readVerifiedPaperRound(source);
  await createDirectory(output);
  await write(join(output, lockFile), raw);
  await write(join(output, tapeFile), input);
  for (const [file, contents] of paperArtifacts(result)) await write(join(output, file), contents);
  return { ...result.receipt, parity: 'byte-for-byte' };
}

try {
  const { positionals: [mode, ...args], values } = parseArgs({ allowPositionals: true, options: { 'observe-account': { type: 'string' } } });
  const account = values['observe-account'];
  if (mode === 'shadow' && args.length === 3) {
    const [symbol, duration, output] = args;
    const seconds = Number(duration);
    if (!Number.isSafeInteger(seconds) || seconds < 15 || seconds > 900) throw new Error('Choose a shadow duration of 15 to 900 seconds.');
    if (account !== undefined && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(account)) throw new Error('Choose a public Phoenix wallet authority.');
    console.log(document(await capturePhoenixPaperRound(symbol.toUpperCase(), seconds, resolve(output), account)).trimEnd());
  } else if (mode === 'replay' && args.length === 2 && account === undefined) {
    console.log(document(await replay(resolve(args[0]), resolve(args[1]))).trimEnd());
  } else throw new Error('Usage: npm run execution:paper -- shadow <symbol> <seconds> <new-folder> [--observe-account <public-authority>] | replay <shadow-folder> <new-folder>');
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Phoenix paper stream failed.');
  process.exitCode = 1;
}
