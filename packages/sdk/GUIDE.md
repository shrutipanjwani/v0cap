# v0cap TypeScript SDK

Use the Phoenix signal graph and paper execution engine with Bun 1.4.5 or Node.js 22.18 and newer.

## Start in this checkout

From the repository root, run the saved BTC maker round with Bun.
The workspace scripts use the pinned Bun binary installed by the existing monorepo bootstrap (`npm ci` on a fresh checkout).

```sh
bun run sdk:replay .market-reps/maker/shared-paper-btc
```

Pass another completed recording to replay it.
Recordings under `.market-reps` are local and are excluded from the package.
The command prints a paper receipt after verifying the archived ledgers.

## Use the SDK in another project

From the repository root, build the installable package.

```sh
bun run sdk:pack
```

From a separate Bun 1.4.5 project, install the tarball and pass an absolute recording path to the CLI.

```sh
bun add /path/to/market-reps/.market-reps/sdk/v0cap-sdk-0.1.0.tgz
bun run --bun v0cap-replay /path/to/recorded-round
```

This works before public registry publication.
Consumers can also import the typed SDK directly as shown below.

## Check SDK code

Run `bun run sdk:lint` from the repository root.
It applies Oxlint and the Landmines recommended rules to SDK and execution sources and the Phoenix maker routing rehearsal.
The additional restrictions check prose comments and explicit package exports.
Use the offline routing rehearsal below to verify order states and accounting.

## Replay a recorded Phoenix round

Pass the directory from `npm run execution:paper -- shadow <symbol> <seconds> <new-directory>` to the SDK.
A completed maker paper stream contains a frozen lock, ordered event tape, four ledgers and a receipt.

```ts
import { replayPhoenixPaperRound } from '@v0cap/sdk';

const round = await replayPhoenixPaperRound(process.argv[2]);
console.log(round.receipt.market, round.receipt.modeledFills, round.receipt.intentSha256);
```

The call runs offline and compares the regenerated decisions, intents, account events, funding and receipt to the archive byte for byte.
It throws if the evidence is missing or differs.
Its result exposes the receipt as an object and each ledger as NDJSON text.
This archive format covers the built-in two-sided maker strategy.
Arena directional trial directories use a separate format.

## Evaluate a signal at a book update

```ts
import { compilePhoenixSignalGraph, type BookSnapshot } from '@v0cap/sdk';

const signal = compilePhoenixSignalGraph({
  version: 'v0cap-phoenix-signal-graph-v1',
  nodes: [
    { id: 'depth', op: 'bid-depth-share-pct', levels: 5 },
    { id: 'gate', op: 'threshold', input: 'depth', operator: 'gte', threshold: 65 }
  ],
  outputs: [{ reference: 'bid-depth', base: 'gate', conditions: [], entry: 'gate' }]
});

export function sample(book: BookSnapshot) {
  return signal.evaluate(book, () => undefined);
}
```

The result contains each node value and the outcome for each strategy reference.
The graph hash identifies the frozen definition.
For lookback signals, supply previously received books through the second argument to `evaluate`.
For recorded metrics, use the third argument to call `phoenixMetric` with the observations available at sample time.
The exported `phoenixMetrics` catalog lists the names, units and supported lookbacks.
Missing inputs produce a null reading.

## Integrate a packet source

Use `startPaperStream` with its original `PaperStreamLock` for incremental maker replay.
Feed ordered `PaperPacket` values, including the recorded paper account events.
Use `startDirectionalLoop` to process directional proposals, timers, funding and account events with your own pricing callback.
These interfaces produce paper evidence and order intents.
Wallet approval and venue dispatch belong to the separate Phoenix pilot.

## Verify maker order routing offline

The paper maker and the SOL pilot use `decideMakerOrders` to assign stable client IDs and emit post-only intents from the strategy and current journal position.
Paper lifecycle updates and reconciled Phoenix account observations feed the same order journal.
The simulator owns its queue estimates, and the live pilot requires wallet approval for submission.

From the repository root, run the rehearsal with a recorded SOL paper pilot directory.

```sh
npm run maker:verify-routing -- .market-reps/maker/paper-pilot/forward-01
```

The command reproduces the recorded quote pair and checks the IDs, sides, prices and quantities encoded in the Phoenix order packets.
It then uses fixture acknowledgments, a partial fill and cancellations to compare both order states after a journal restart and duplicate delivery.
The rehearsal runs offline and produces no signed transaction.

## Blind maker fill scoring

Each new one-lot SOL-PERP pilot freezes the scorer fingerprint and its acceptance criteria when the quotes are prepared.
Use the executable revision recorded by the pilot.
Set `round` to a completed pilot round directory, `public` to a new private working directory, and `wallet` to the parent pilot wallet directory (also the directory for round one).

```sh
bun run maker:blind export "$round" "$public"
bun run maker:blind seal "$public"
bun run maker:blind reveal "$round" "$public"
bun run maker:blind report "$wallet"
```

The export contains quote terms, public books and public fills.
The seal command runs offline using only that export and the installed code.
It fixes simulated arrival at submission plus 250 ms and brackets the approved expiry slot with venue-timestamped book updates.
Second-resolution boundary prints can produce a 0–1 lot range.
The reveal command reproduces the seal from the original public tape before reading the reconciled Phoenix fills.
It checks quote IDs, actual acknowledgment book freshness and whether a manual cancellation shortened the comparison.
Keep the report local unless the owner chooses to disclose quote identities and strategy evidence.

The report counts invented fills, missed fills, abstentions and excluded quotes separately.
Precision counts verified fills among definite fill calls.
Recall counts definite fill calls among all eligible real fills, including fills on which the model abstained.
Coverage counts definite calls among all quotes, including exclusions in the denominator.
Timing error uses matched definite fills with an unambiguous modeled fill second.

Older rounds are development evidence.
The preregistered primary candidate assumes zero queue ahead and includes uncross prints.
Two displayed-depth models provide benchmarks.
The proposed gate requires lower bounds of 90% for precision, 80% for recall and 80% for definite coverage.
It uses the first approved quote pair per UTC day, treats the day as the independent sampling unit, and applies one-sided Hoeffding bounds for bounded paired counts with a 5% error budget split across the three metrics and successive daily looks.
Interpreting these bounds assumes independent, representative days with a stable distribution of outcomes.
Missing round reports block the gate.
The result applies to replay at this market, size and order type.
