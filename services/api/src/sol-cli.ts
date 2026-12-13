import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { freezeSolStrategy, loadSolStrategy } from './sol-artifact.ts';
import { captureSolSession, paperFromRecording } from './sol-paper.ts';
import { replaySolSession } from './sol-session.ts';

const [command, directory, selector, destination, argument, wallet] = process.argv.slice(2);
const usage = [
  'npm run execution:sol -- freeze ARTIFACT_DIR SUBMISSION.json',
  'npm run execution:sol -- recording ARTIFACT_DIR DIGEST NEW_RUN_DIR DIRECTIONAL_RECORDING_DIR',
  'npm run execution:sol -- paper ARTIFACT_DIR DIGEST NEW_RUN_DIR [SECONDS]',
  'npm run execution:sol -- replay ARTIFACT_DIR DIGEST SESSION.sqlite',
  'npm run execution:sol -- verify ARTIFACT_DIR DIGEST NEW_RUN_DIR [FORWARD_PAPER.sqlite]',
  'npm run execution:sol -- verify-scoped ARTIFACT_DIR DIGEST NEW_RUN_DIR FORWARD_PAPER.sqlite CANARY_PROGRAM.so',
  'npm run execution:sol -- prepare-canary-grant CANARY_PROGRAM.so SCOPED_RECEIPT.json DEPLOYED_PROGRAM OWNER RELAY',
  'npm run execution:sol -- review-canary-release CANARY_PROGRAM.so SCOPED_RECEIPT.json [DEPLOYED_PROGRAM_ADDRESS]',
  'npm run execution:sol -- prepare ARTIFACT_DIR DIGEST NEW_RUN_DIR SECONDS PUBLIC_WALLET',
  'Use the digest printed by your own freeze. The prepare command writes an unsigned transaction.',
  'LiteSVM verification needs RISE_SDK_LOCALNET_ETERNAL_SO, RISE_SDK_LOCALNET_EMBER_SO, RISE_SDK_LOCALNET_FLIGHT_SO and RISE_SDK_LOCALNET_HAWKEYE_SO.',
].join('\n');
if (command === '--help') { console.log(usage); process.exit(0); }
if (!directory || !selector) throw new Error(usage);
if (command === 'prepare-canary-grant') {
  if (!destination || !argument || !wallet) throw new Error(usage);
  const { prepareCanaryGrant } = await import('./sol-canary-grant.ts');
  console.log(JSON.stringify(await prepareCanaryGrant(directory, selector, destination, argument, wallet), null, 2));
} else if (command === 'review-canary-release') {
  const { reviewCanaryRelease } = await import('./sol-canary-release.ts');
  console.log(JSON.stringify(await reviewCanaryRelease(directory, selector, destination), null, 2));
} else if (command === 'freeze') {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  console.log(await freezeSolStrategy(JSON.parse(await readFile(selector, 'utf8')), directory));
} else {
  const artifact = await loadSolStrategy(directory, selector);
  if (!destination) throw new Error('Supply a new output directory, or the session.sqlite file for replay.');
  if (command === 'replay') console.log(JSON.stringify(replaySolSession(resolve(destination), artifact), null, 2));
  else if (command === 'recording') {
    if (!argument) throw new Error('Supply a verified directional recording directory after the output directory.');
    await mkdir(destination, { mode: 0o700 });
    console.log(JSON.stringify(await paperFromRecording(artifact, argument, destination), null, 2));
  } else if (command === 'paper' || command === 'verify' || command === 'verify-scoped' || command === 'prepare') {
    if (command === 'prepare' && !wallet) throw new Error('Supply the duration in seconds and the public Phoenix account authority.');
    if (command === 'verify-scoped' && (!argument || !wallet)) throw new Error('Supply a completed recording and the compiled canary program.');
    await mkdir(destination, { mode: 0o700 });
    const result = command === 'paper' || command === 'prepare' ? await captureSolSession(artifact, destination, Number(argument ?? 90), randomUUID(),
      command === 'prepare' ? wallet : undefined) :
      await (await import('./local/verify-sol-strategy.ts')).verifySolStrategy(artifact, destination, argument, command === 'verify-scoped' ? wallet : undefined);
    console.log(JSON.stringify(result, null, 2));
  } else throw new Error('Unknown SOL strategy command.');
}
