import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { address, createSolanaRpc, getAddressDecoder, getAddressEncoder, getProgramDerivedAddress } from '@solana/kit';

export const deploymentLoader = address('BPFLoaderUpgradeab1e11111111111111111111111');

export async function reviewCanaryRelease(elfPath: string, receiptPath: string, deployedProgram?: string) {
  const [elf, json] = await Promise.all([readFile(elfPath), readFile(receiptPath, 'utf8')]);
  const proof = JSON.parse(json);
  const digest = createHash('sha256').update(elf).digest('hex');
  if (proof.source !== 'phoenix-paper' || proof.venue !== 'phoenix-litesvm' ||
      proof.scopedAuthority?.binarySha256 !== digest || !proof.scopedAuthority.approvalSignature ||
      proof.endingBaseLots !== '0' || proof.fills?.length !== 2 ||
      !proof.fills.every((f: { leg: string; filledBaseLots: string; positionBaseLots: string }, i: number) =>
        f.leg === (i === 0 ? 'entry' : 'exit') && f.filledBaseLots === '1' && f.positionBaseLots === (i === 0 ? '1' : '0'))) {
    throw new Error('Supply the compiled program and its successful scoped Phoenix rehearsal receipt.');
  }
  const rpc = createSolanaRpc(process.env.MARKET_REPS_SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com');
  const options = () => ({ abortSignal: AbortSignal.timeout(10_000) });
  if (await rpc.getGenesisHash().send(options()) !== '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d') throw new Error('Expected Solana mainnet.');
  const rent = (bytes: number) => rpc.getMinimumBalanceForRentExemption(BigInt(bytes), { commitment: 'finalized' }).send(options());
  const [programRent, dataRent] = await Promise.all([rent(36), rent(45 + elf.length)]);
  if (deployedProgram) {
    const program = address(deployedProgram);
    const [dataKey] = await getProgramDerivedAddress({ programAddress: deploymentLoader, seeds: [getAddressEncoder().encode(program)] });
    const { value: [code, storage] } = await rpc.getMultipleAccounts([program, dataKey], { commitment: 'finalized', encoding: 'base64' }).send(options());
    if (!code?.executable || code.owner !== deploymentLoader || !storage || storage.executable || storage.owner !== deploymentLoader) {
      throw new Error('Expected an executable loader-v3 program and its program data account.');
    }
    const header = Buffer.from(code.data[0], 'base64');
    const data = Buffer.from(storage.data[0], 'base64');
    if (header.length !== 36 || header.readUInt32LE() !== 2 || getAddressDecoder().decode(header.subarray(4)) !== dataKey ||
        data.length < 45 + elf.length || data.readUInt32LE() !== 3 || data[12] !== 0 ||
        !data.subarray(45, 45 + elf.length).equals(elf) || data.subarray(45 + elf.length).some(v => v !== 0)) {
      throw new Error('The deployed program must be immutable and match the rehearsed executable.');
    }
  }
  return { cluster: 'solana-mainnet', program: deployedProgram ?? null, verifiedImmutableDeployment: Boolean(deployedProgram),
    strategyDigest: proof.artifactSha256, binarySha256: digest, bytes: elf.length,
    programRentLamports: String(programRent), programDataRentLamports: String(dataRent), deploymentRentLamports: String(programRent + dataRent) };
}
