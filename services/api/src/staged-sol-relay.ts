import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { address } from '@solana/kit';
import { runSelectedPilot } from './sol-worker.ts';

const [directory, id, grant, ...extra] = process.argv.slice(2);
if (!directory || extra.length || (!!id !== !!grant))
  throw new Error('Supply the staging directory to inspect, or the directory, promotion ID and finalized grant file to run unsigned.');
const stage = resolve(directory);
const config = JSON.parse(await readFile(join(stage, 'review.json'), 'utf8'));
const elf = join(stage, 'guard.so');
const receipt = join(stage, 'rehearsal.json');
const proof = JSON.parse(await readFile(receipt, 'utf8'));
if (config.cluster !== 'solana-mainnet' || config.workerMode !== '--unsigned' ||
    createHash('sha256').update(await readFile(elf)).digest('hex') !== config.guardSha256 ||
    proof.scopedAuthority?.binarySha256 !== config.guardSha256 || config.strategyDigest !== proof.artifactSha256)
  throw new Error('Staged release differs from the reviewed guard or strategy.');
const binding = { owner: address(config.owner), relay: address(config.relay), program: address(config.program),
  strategyDigest: config.strategyDigest };
if (!id) {
  console.log(JSON.stringify({ ...binding, mode: 'unsigned', status: 'staged' }));
} else {
  process.env.V0CAP_CANARY_ELF = elf;
  process.env.V0CAP_CANARY_RECEIPT = receipt;
  console.log(JSON.stringify(await runSelectedPilot([id, '--scoped', grant, '--unsigned'], binding)));
}
