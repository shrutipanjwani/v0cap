# v0cap TypeScript SDK

Use the Phoenix signal graph and paper execution engine with Bun 1.4.5 or Node.js 22.18 and newer.

## Start in this checkout

Install dependencies with `npm ci` at the repository root.
For an offline example, run `node examples/quickstart.mjs` to compare six SOL breakout rules on controlled inputs.

To replay your own Phoenix maker round, first record 20 seconds of the public BTC book.
The recording requires network access and a new output directory.
The replay runs offline using the Bun binary installed by npm.

```sh
npm run execution:paper -- shadow BTC 20 .market-reps/maker/sdk-btc
npm run sdk:replay -- .market-reps/maker/sdk-btc
```

Pass another completed recording to replay it.
Recordings under `.market-reps` are local and are excluded from the package.
The command prints a paper receipt after verifying the archived ledgers.

## Use the SDK in another project

From the repository root, build the installable package.

```sh
npm run sdk:pack
```

From a separate Bun 1.4.5 project, install the tarball and pass an absolute recording path to the CLI.

```sh
bun add /path/to/v0cap/.market-reps/sdk/v0cap-sdk-0.1.0.tgz
bun run --bun v0cap-replay /path/to/recorded-round
```

This works before public registry publication.
Consumers can also import the typed SDK directly as shown below.

## Check SDK code

Run `npm run sdk:lint` from the repository root.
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

## Range breakout on Phoenix

The breakout rule measures how far the current midpoint has risen above the highest observed midpoint during the previous eight seconds.
At sample time `t`, the graph takes the fresh midpoint as of `t - 8s` as its starting value and examines book updates in `[t - 8s, t)` on the replay clock.
All updates at `t` are excluded from the high, including earlier sequences with that same timestamp.
The midpoint is calculated from best bid and ask in integer quote lots.
The rule requires fresh reference books at offsets of 2, 4, 6 and 8 seconds.
Missing required inputs produce an unavailable signal.

```ts
import { buildPhoenixStrategyGraph, compilePhoenixSignalGraph, priorWindowBooks } from '@v0cap/sdk';

const definition = buildPhoenixStrategyGraph([{ kind: 'breakout', threshold: 0.5 }])!;
const graph = compilePhoenixSignalGraph(definition);
const sample = graph.evaluate(currentBook, freshBookAtLookback, undefined,
  ago => priorWindowBooks(orderedFrames, sampledAt, ago, frame => frame.at, frame => frame.book));
```

Supply ordered frames and the sample timestamp on the same clock, and resolve lookbacks with the trial's book freshness cutoff.
The output is `10_000 × (current midpoint - prior high) / prior high`, in basis points.
For example, a recorded SOL-PERP update at 14:35:52.343 UTC on 11 December 2026 had a prior high of $56.625 and a midpoint of $56.655.
Its 5.298 bps reading passed the 0.5 bps threshold.
An entry still depends on position, window and execution constraints.
In Arena, choose Range breakout, replay the pair and open **Inspect this decision**.
A saved forward round also offers **Trace this decision** to step through the book, threshold and paper order intent checked against the ledger.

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
npm run maker:verify-routing -- /path/to/sol-paper-pilot
```

The command reproduces the recorded quote pair and checks the IDs, sides, prices and quantities encoded in the Phoenix order packets.
It then uses fixture acknowledgments, a partial fill and cancellations to compare both order states after a journal restart and duplicate delivery.
The rehearsal runs offline and produces no signed transaction.

## Blind maker fill scoring

Each new one-lot SOL-PERP pilot freezes the scorer fingerprint and its acceptance criteria when the quotes are prepared.
Use the executable revision recorded by the pilot.
Set `round` to a completed pilot round directory, `public` to a new private working directory, and `wallet` to the parent pilot wallet directory (also the directory for round one).

```sh
npm run maker:blind -- export "$round" "$public"
npm run maker:blind -- seal "$public"
npm run maker:blind -- reveal "$round" "$public"
npm run maker:blind -- report "$wallet"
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

## Compare immediate execution with TWAP

`priceForSize(book, side, quantityLots, marketUnits, limitQuoteLotsPerUnit?)` walks the indicated side of a Phoenix book.
It returns the covered base lots and the volume-weighted price in USD if all requested lots fit.
In graph v4, a `price-for-size-usd` node accepts a side, base-lot count as a decimal string, and the instrument’s tick size and lot precision.
Use the full-size value as a numeric input to a threshold or change node.

`openPaperTwap(databasePath, parent, frames, throughAt)` replays an execution schedule on recorded books in receipt order.
Use a null book for a feed gap and a verified tape end time for `throughAt`.
The parent locks market, signal and tape hashes, side, quantity in lots, absolute cap in quote lots per base unit, tick and fee terms, schedule, freshness and latency.
One call to `next()` atomically journals the next paper child and its remaining displayed liquidity.
Reopen the same database with the same terms and frames to resume.
`report()` includes each child, its decision-time indication, arrival depth, fees and deadline shortfall.
`close()` releases the database handle.

From the repository root, use a frozen directional round and a local database path:

```sh
npm run paper:twap -- ROUND_DIRECTORY paper.sqlite result.json 5 2 momentum
npm run paper:twap -- ROUND_DIRECTORY paper.sqlite result.json 5 Infinity momentum
```

The first invocation commits up to two new TWAP children.
The second finishes the same five-child schedule.
The comparison uses the first priced entry of the specified frozen strategy, verifies the source receipt, and checks that the immediate control reproduces its original fill and fee.
The deadline midpoint values outstanding quantity for implementation shortfall.
It is a reference mark and carries no fill guarantee.

## Grid and technical analysis runners

Use the SDK commands below to compare three paper strategies on one archived BTC-PERP market stream.
The grid posts on both sides of its initial anchor and places the reverse order one spacing away after each completed rung.
Open orders reserve capacity under the inventory cap.
Its maker model shares each public print's volume across eligible orders in price and time order and requires a trade strictly through the resting price.
TA uses closed midpoint bars, warms up after missing data, enters long on a qualifying cross and sells up to the held position on its exit cross.
The EMA preset uses fast and slow exponential averages and the RSI preset uses Wilder smoothing.
Both model 250 ms order latency and require a book received within one second.
The report marks open positions and includes execution fees before funding.

```sh
npm run paper:strategy -- grid
npm run paper:strategy -- ema
npm run paper:strategy -- rsi
npm run paper:strategy -- grid demo grid.sqlite 220
npm run paper:strategy -- grid demo grid.sqlite Infinity report
```

Replace the preset with a JSON file matching `RunnerSpec` to configure level count, spacing, size, inventory cap, bar interval or indicator parameters.
Replace `demo` with a verified Phoenix paper-stream archive folder to run another market.
The CLI stores the complete decision and order ledger with the input cursor in SQLite.
A zero packet budget reads the saved status and a subsequent invocation resumes the same locked configuration.
The SDK function `startPhoenixRunner(rules, spec, tapeHash)` accepts receipt-ordered `PhoenixRunnerEvent` packets through `ingest` and returns the current ledger through `report()`.
