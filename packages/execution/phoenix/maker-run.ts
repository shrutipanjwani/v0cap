import { document, ndjson } from '../artifacts.ts';
import { makerLifecycleProtocol, sha256 } from '../order-evidence.ts';
import { legacyPaperPilotPolicy, makerPolicy, marketPaperPilotPolicy, paperPilotPolicy } from './maker-policy.ts';
import { createMakerShadow, parseMakerEvent } from './maker-runtime.ts';
import { isPhoenixSymbol, type PhoenixMakerRules } from './market.ts';

export type MakerLock = {
  policy: typeof makerPolicy | typeof legacyPaperPilotPolicy | typeof paperPilotPolicy | typeof marketPaperPilotPolicy;
  rules: PhoenixMakerRules;
  lockedAt?: number;
};

export function readMakerLock(raw: string): MakerLock {
  const lock = JSON.parse(raw) as MakerLock | null;
  if (!lock || ![document(makerPolicy), document(legacyPaperPilotPolicy), document(paperPilotPolicy), document(marketPaperPilotPolicy)].includes(document(lock.policy)) ||
      !isPhoenixSymbol(lock.rules?.symbol) || (lock.policy.version !== marketPaperPilotPolicy.version && lock.rules.symbol !== 'SOL') || !Number.isSafeInteger(lock.rules.tickSize) || lock.rules.tickSize <= 0 ||
      !Number.isSafeInteger(lock.rules.baseLotsDecimals) || lock.rules.baseLotsDecimals < 0 || lock.rules.baseLotsDecimals > 18 ||
      (lock.lockedAt !== undefined && (!Number.isSafeInteger(lock.lockedAt) || lock.lockedAt <= 0))) {
    throw new Error('The maker run needs a supported policy and valid frozen Phoenix SOL market rules.');
  }
  return lock;
}

export function startMakerRun(lock: MakerLock) {
  return createMakerShadow(lock.rules, sha256(document(lock)), lock.policy);
}

export function replayMakerEvents(input: string, run: ReturnType<typeof startMakerRun>) {
  for (const line of input.trimEnd().split('\n')) run.ingest(parseMakerEvent(line));
}

export function makerArtifacts(lock: MakerLock, input: string, run: ReturnType<typeof startMakerRun>) {
  const { decisions, observed, lifecycle, stats } = run.finish();
  const decisionLedger = ndjson(decisions);
  const publicFillComparison = ndjson(observed);
  const quoteLifecycle = ndjson(lifecycle);
  const receipt = { protocol: lock.policy.version, policySha256: sha256(document(lock)), inputSha256: sha256(input),
    decisionSha256: sha256(decisionLedger), publicFillComparisonSha256: sha256(publicFillComparison),
    observation: 'public-prints-vs-paper-quotes', ...stats };
  const lifecycleReceipt = { protocol: makerLifecycleProtocol, inputSha256: receipt.inputSha256,
    decisionSha256: receipt.decisionSha256, quoteLifecycleSha256: sha256(quoteLifecycle) };
  return { decisionLedger, publicFillComparison, quoteLifecycle, lifecycle, receipt, lifecycleReceipt };
}
