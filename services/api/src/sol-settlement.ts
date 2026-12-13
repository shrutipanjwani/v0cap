import { Side } from '@ellipsis-labs/rise';
import {
  advanceInnerPath,
  decodeTradeSummaryEvent,
  parseEventsFromExecutedInstructions,
} from '@ellipsis-labs/rise/litesvm';
import type { ExecutedInstruction } from '@ellipsis-labs/rise/litesvm';
import {
  getBase58Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  type Address,
} from '@solana/kit';
import type { SolOrder } from '@market-reps/execution/phoenix/sol-program';

export type InnerIoc = { programIdIndex: number; data: string; stackHeight?: number | null };
export function finalizedSolFill(
  order: SolOrder,
  signed: string,
  program: Address,
  groups: readonly { index: number; instructions: readonly InnerIoc[] }[],
  rejected: boolean,
  guard?: { program: Address; state: Address; authority: Address },
) {
  const tx = getTransactionDecoder().decode(Buffer.from(signed, 'base64'));
  const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (message.version !== 0) throw new Error('Expected a v0 SOL promotion transaction.');
  const ix = message.instructions[0];
  if (message.instructions.length !== 1 || message.staticAccounts[ix.programAddressIndex] !== (guard?.program ?? program) || !ix.data)
    throw new Error('Unexpected finalized transaction instructions.');
  if (guard) {
    const data = Buffer.from(ix.data);
    const indexes = ix.accountIndices ?? [];
    if (message.staticAccounts[indexes[1]] !== guard.state || message.staticAccounts[indexes[6]] !== guard.authority ||
        data.length !== 33 || data[0] !== (order.leg === 'entry' ? 1 : 2) ||
        (data.readBigUInt64LE(17) | data.readBigUInt64LE(25) << 64n) !== BigInt(order.clientOrderId)) {
      throw new Error('Finalized order disagrees with the scoped grant.');
    }
  }
  if (rejected) return { filledBaseLots: '0', quoteLots: '0', feeQuoteLots: '0' };
  const trace: ExecutedInstruction[] = [{ programAddress: guard?.program ?? program, data: Uint8Array.from(ix.data), stackPath: [0] }];
  for (const group of groups) {
    if (group.index !== 0) throw new Error('Unexpected inner instruction group.');
    const path: number[] = [];
    for (const inner of group.instructions) {
      advanceInnerPath(path, inner.stackHeight ?? null);
      trace.push({
        programAddress: message.staticAccounts[inner.programIdIndex],
        data: Uint8Array.from(getBase58Encoder().encode(inner.data)),
        stackPath: [0, ...path],
      });
    }
  }
  const parsed = parseEventsFromExecutedInstructions(trace, program);
  if (parsed.orphanLogs.length || parsed.instructions.some((i) => i.failures.length))
    throw new Error('Incomplete Phoenix log evidence.');
  const summaries = parsed.instructions.flatMap((i) => i.events.map(decodeTradeSummaryEvent)).filter((s) => s !== null);
  if (
    summaries.length !== 1 ||
    summaries[0].side !== (order.leg === 'entry' ? Side.Bid : Side.Ask) ||
    summaries[0].baseLotsFilled !== 1n
  )
    throw new Error('Confirmed Phoenix trade summary differs from the approved IOC.');
  return {
    filledBaseLots: '1',
    quoteLots: String(summaries[0].quoteLotsFilled),
    feeQuoteLots: String(summaries[0].feeInQuoteLots),
  };
}
