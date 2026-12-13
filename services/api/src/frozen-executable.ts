import { execFile } from 'node:child_process';
import { link, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { document, sha256 } from '@market-reps/execution';

type Entry = 'maker-program' | 'sol-program';
type Manifest = { schema: string; executableSha256: string };
const root = fileURLToPath(new URL('../../../', import.meta.url));

export async function freezeExecutable(directory: string, entry: Entry, manifestFor: (hash: string) => Manifest) {
  const temp = await mkdtemp(join(directory, '.freeze-'));
  try {
    const compiled = import.meta.url.endsWith('.js');
    const output = compiled ? fileURLToPath(new URL('./' + entry + '.mjs', import.meta.url)) : join(temp, 'strategy.mjs');
    if (!compiled) await promisify(execFile)(join(root, 'node_modules/.bin/bun'), ['build',
      'packages/execution/phoenix/' + entry + '.ts', '--target=node', '--format=esm', '--outfile=' + output], { cwd: root });
    const executable = await readFile(output, 'utf8');
    const manifest = manifestFor(sha256(executable));
    const digest = sha256(document(manifest));
    const contents = document({ manifest, executable });
    const staged = join(temp, 'artifact.json'), path = join(directory, digest + '.json');
    await writeFile(staged, contents, { flag: 'wx', flush: true, mode: 0o600 });
    try { await link(staged, path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || await readFile(path, 'utf8') !== contents) throw error;
    }
    return digest;
  } finally { await rm(temp, { recursive: true, force: true }); }
}

export async function loadExecutable<M extends Manifest, T>(directory: string, digest: string, schema: M['schema']) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('Supply the digest returned by the local strategy freeze.');
  const { manifest, executable } = JSON.parse(await readFile(join(directory, digest + '.json'), 'utf8')) as
    { manifest: M; executable: string };
  if (manifest.schema !== schema || sha256(document(manifest)) !== digest || sha256(executable) !== manifest.executableSha256)
    throw new Error('Frozen strategy digest mismatch.');
  const module = await import('data:text/javascript;base64,' + Buffer.from(executable).toString('base64')) as T;
  return { manifest, module };
}
