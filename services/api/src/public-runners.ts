import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { runnerPresets, runnerTape, runPaperStrategy } from './strategy-runners.ts';

export function registerPaperRunners(app: FastifyInstance) {
  let tape: ReturnType<typeof runnerTape> | undefined;
  app.post<{Body:{preset: keyof typeof runnerPresets}}>('/api/paper/strategy-run', {
    schema:{body:{type:'object',additionalProperties:false,required:['preset'],properties:{preset:{enum:Object.keys(runnerPresets)}}}},
  },async ({body})=>{
    tape ??= runnerTape().catch(error=>{tape=undefined;throw error;});
    const folder=new URL('../../../.market-reps/public-execution/',import.meta.url);
    await mkdir(folder,{recursive:true,mode:0o700});
    const result=runPaperStrategy(await tape,runnerPresets[body.preset],fileURLToPath(new URL('runners.sqlite',folder)));
    const {runId,ledgerHash,orders,fills,positionLots,feesUsd,markedPnlBeforeFundingUsd,trace}=result;
    return {runId,ledgerHash,orders,fills,positionLots,feesUsd,markedPnlBeforeFundingUsd,
      baseLotsDecimals:result.terms.rules.baseLotsDecimals,trace};
  });
}
