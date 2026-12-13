import { createHash } from 'node:crypto';
import { getCreateAccountInstruction, getCreateAccountWithSeedInstruction, SYSTEM_PROGRAM_ADDRESS } from '@solana-program/system';
import { address, AccountRole, createAddressWithSeed, createNoopSigner, getAddressEncoder, getProgramDerivedAddress,
  type Address, type Instruction } from '@solana/kit';

import { deploymentLoader } from './sol-canary-release.ts';

export async function canaryDeployment(elf: Buffer, owner: Address, program: Address,
  rent: { buffer: bigint; program: bigint }) {
  const seed = 'v0cap-' + createHash('sha256').update(elf).digest('hex').slice(0, 26);
  const buffer = await createAddressWithSeed({ baseAddress: owner, seed, programAddress: deploymentLoader });
  const [programData] = await getProgramDerivedAddress({ programAddress: deploymentLoader,
    seeds: [getAddressEncoder().encode(program)] });
  const payer = createNoopSigner(owner);
  const readonly = (address: Address) => ({ address, role: AccountRole.READONLY });
  const writable = (address: Address) => ({ address, role: AccountRole.WRITABLE });
  const authority = { address: owner, role: AccountRole.READONLY_SIGNER };
  const loader = (accounts: Instruction['accounts'], data: Buffer): Instruction => ({ programAddress: deploymentLoader, accounts, data });
  const steps: { name: string; instructions: Instruction[] }[] = [{ name: 'initialize-buffer', instructions: [
    getCreateAccountWithSeedInstruction({ payer, newAccount: buffer, base: owner, seed, amount: rent.buffer,
      space: 37 + elf.length, programAddress: deploymentLoader }),
    loader([writable(buffer), readonly(owner)], Buffer.alloc(4)),
  ] }];
  for (let offset = 0; offset < elf.length; offset += 900) {
    const chunk = elf.subarray(offset, offset + 900);
    const data = Buffer.alloc(16 + chunk.length);
    data.writeUInt32LE(1);
    data.writeUInt32LE(offset, 4);
    data.writeBigUInt64LE(BigInt(chunk.length), 8);
    chunk.copy(data, 16);
    steps.push({ name: 'write-' + offset, instructions: [loader([writable(buffer), authority], data)] });
  }
  const deploy = Buffer.alloc(12);
  deploy.writeUInt32LE(2);
  deploy.writeBigUInt64LE(BigInt(elf.length), 4);
  steps.push({ name: 'deploy', instructions: [
    getCreateAccountInstruction({ payer, newAccount: createNoopSigner(program), space: 36,
      lamports: rent.program, programAddress: deploymentLoader }),
    loader([{ address: owner, role: AccountRole.WRITABLE_SIGNER }, writable(programData), writable(program), writable(buffer),
      readonly(address('SysvarRent111111111111111111111111111111111')), readonly(address('SysvarC1ock11111111111111111111111111111111')),
      readonly(SYSTEM_PROGRAM_ADDRESS), authority], deploy),
  ] }, { name: 'make-immutable', instructions: [loader([writable(programData), authority], Buffer.from([4, 0, 0, 0]))] });
  return { buffer, programData, steps };
}
