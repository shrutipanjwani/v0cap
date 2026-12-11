import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { makerLifecycleFile, makerLifecycleProtocol, makerLifecycleReceipt, sha256 } from './maker-order-evidence.ts';
import type { QuoteLifecycleEvent } from './maker-order-evidence.ts';
import { capturePhoenixAccountHistory, importPhoenixAccountHistory } from './phoenix-account-history.ts';
import { parseAccountEvidence, reconcileMakerOrders } from './phoenix-order-reconciliation.ts';
import type { PublicFillComparison } from './phoenix-order-reconciliation.ts';
import { document, ndjson } from './replay-artifact.ts';

try {
  const [source, output, option, ...args] = process.argv.slice(2);
  const fetchHistory = option === '--phoenix-trader';
  const historyFile = option === '--history' || option === '--history-fixture';
  if (!source || !output || (fetchHistory ? args.length < 1 || args.length > 3 : historyFile ? args.length !== 1 :
    args.length !== 0 || option?.startsWith('--'))) throw new Error('Usage: npm run maker:reconcile -- <maker-run-folder> <new-output-folder> ' +
      '[account-evidence.json | --phoenix-trader <trader-pda> [pda-index] [subaccount-index] | --history <recording.json> | --history-fixture <recording.json>]');
  const destination = resolve(output);
  const accountFile = fetchHistory ? undefined : historyFile ? args[0] : option;
  const [lifecycle, lifecycleReceipt, input, decisions, lock, makerReceipt, publicFills, accountFileContent] = await Promise.all([
    readFile(join(source, makerLifecycleFile), 'utf8'),
    readFile(join(source, makerLifecycleReceipt), 'utf8'),
    readFile(join(source, 'maker-events.ndjson'), 'utf8'),
    readFile(join(source, 'decisions.ndjson'), 'utf8'),
    readFile(join(source, 'maker-lock.json'), 'utf8'),
    readFile(join(source, 'receipt.json'), 'utf8'),
    readFile(join(source, 'public-fill-comparison.ndjson'), 'utf8'),
    accountFile === undefined ? undefined : readFile(accountFile, 'utf8'),
  ]);
  const receipt = JSON.parse(lifecycleReceipt);
  const maker = JSON.parse(makerReceipt);
  if (receipt?.protocol !== makerLifecycleProtocol || receipt.inputSha256 !== sha256(input) ||
      receipt.decisionSha256 !== sha256(decisions) || receipt.quoteLifecycleSha256 !== sha256(lifecycle) ||
      maker?.policySha256 !== sha256(lock) || receipt.inputSha256 !== maker.inputSha256 || receipt.decisionSha256 !== maker.decisionSha256 ||
      maker.publicFillComparisonSha256 !== sha256(publicFills)) {
    throw new Error('The maker evidence differs from its recorded hashes.');
  }
  const rules = JSON.parse(lock).rules;
  const market = rules?.marketPubkey;
  if (typeof market !== 'string' || !market) throw new Error('The maker run does not identify its Phoenix market.');
  const events = lifecycle ? lifecycle.trimEnd().split('\n').map(line => JSON.parse(line) as QuoteLifecycleEvent) : [];
  const bindings = { market, inputSha256: receipt.inputSha256, quoteLifecycleSha256: receipt.quoteLifecycleSha256 };
  let account = accountFileContent;
  let historyRecording: string | undefined;
  let history: ReturnType<typeof importPhoenixAccountHistory>['history'] | undefined;
  if (fetchHistory || historyFile) {
    const tape = input.trimEnd();
    const first = JSON.parse(tape.slice(0, tape.indexOf('\n')));
    const last = JSON.parse(tape.slice(tape.lastIndexOf('\n') + 1));
    if (rules.symbol !== 'SOL' || last.kind !== 'end' || !Number.isSafeInteger(first.at) || !Number.isSafeInteger(last.at) ||
        first.at <= 0 || first.at >= last.at) throw new Error('Account history needs a completed Phoenix SOL maker tape.');
    const scope = { ...bindings, startAt: first.at, endAt: last.at, baseLotsDecimals: rules.baseLotsDecimals };
    function accountIndex(value?: string) {
      if (value !== undefined && !/^\d{1,3}$/.test(value)) throw new Error('Supply a numeric Phoenix account index.');
      return value === undefined ? 0 : Number(value);
    }
    const recording = fetchHistory ? await capturePhoenixAccountHistory(scope, {
      trader: args[0], traderPdaIndex: accountIndex(args[1]), subaccountIndex: accountIndex(args[2]),
    }) : JSON.parse(accountFileContent!);
    historyRecording = document(recording);
    const imported = importPhoenixAccountHistory(recording, scope, events, option === '--history-fixture');
    history = imported.history;
    account = document(imported.evidence);
  }
  const evidence = account === undefined ? undefined : parseAccountEvidence(JSON.parse(account), bindings);
  const prints = publicFills ? publicFills.trimEnd().split('\n').map(line => JSON.parse(line) as PublicFillComparison) : [];
  const { orders, unmatched, summary } = reconcileMakerOrders(events, evidence, prints);
  const orderComparison = ndjson(orders);
  const unmatchedEvidence = ndjson(unmatched);
  const report = { protocol: 'v0cap-maker-calibration-v1', market, inputSha256: receipt.inputSha256,
    quoteLifecycleSha256: receipt.quoteLifecycleSha256, accountEvidenceSha256: account === undefined ? null : sha256(account),
    orderComparisonSha256: sha256(orderComparison), unmatchedEvidenceSha256: sha256(unmatchedEvidence), ...summary,
    ...(historyRecording === undefined ? {} : { accountHistorySha256: sha256(historyRecording), history }) };
  await mkdir(dirname(destination), { recursive: true });
  await mkdir(destination, { mode: 0o700 });
  const write = (name: string, data: string) => writeFile(join(destination, name), data, { flag: 'wx', mode: 0o600, flush: true });
  await Promise.all([write('order-comparison.ndjson', orderComparison), write('unmatched-venue-events.ndjson', unmatchedEvidence)]);
  if (historyRecording !== undefined && account !== undefined) await Promise.all([
    write('phoenix-account-history.json', historyRecording), write('account-evidence.json', account),
  ]);
  await write('receipt.json', document(report));
  console.log(JSON.stringify(report));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Phoenix order reconciliation failed.');
  process.exitCode = 1;
}
