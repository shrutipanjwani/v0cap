# v0cap Execution Framework

Record a Solana market, run a frozen strategy against it, and verify the resulting order evidence offline.
Phoenix perps is the first venue, and the reference strategy is a two-sided quoter that skews with inventory.
The framework is a TypeScript workspace package used by the v0cap service and local CLI.

## Run it

From the repository root, install dependencies with `npm ci` on Node 22.18 or later.
Run a shadow session for an active Phoenix market and replay it offline.
Each run pins that market's current tick size, lot precision and fees.

```sh
npm run execution:paper -- shadow BTC 90 .market-reps/maker/btc-shadow
npm run execution:paper -- replay .market-reps/maker/btc-shadow .market-reps/maker/btc-replay
```

The paper stream records Phoenix L2 updates and public prints, clock ticks, published funding observations and paper account lifecycle events.
An optional `--observe-account <public-authority>` adds read-only Phoenix account snapshot and delta receipts with a content fingerprint.
Paper fills alone change simulated inventory.
The stream preserves receipt time and sequence, including events with the same timestamp.
Funding keeps its separate effective time, uses the paper position held before settlement, and labels earlier observations and ambiguous ordering.
The replay command compares decision, order-intent, account and funding ledgers plus the receipt byte for byte.

## Arena paper trials

Choose SOL-PERP or BTC-PERP before drafting a thesis.
Arena uses the shared ordered loop for the market tape and applies the directional strategy rules to that tape with a 1s book cutoff.
The forward lock binds the market, its recorded tick and lot settings, the paper size, and every rule fingerprint.
Capital Readiness applies the same thresholds and counts only funding-reconciled evidence for the matching market and lock.
An archived SOL lock keeps its original execution settings on repeat.

To seed the shared BTC research tape on a fresh checkout, run this once from the repo root.
Set `MARKET_REPS_BTC_LAB_TAPE` on the API to use a different recorded folder.

```sh
npm run capture:perp -- .market-reps/strategy/btc-perp-live-01 150 --market BTC-PERP --without-coingecko
```

The workspace can also use a completed paper round for research.

## Legacy SOL paper pilot

The original SOL-only paper pilot is available for comparing historical runs under its original policy.
Capture a short paper run against the public Phoenix feed, verify it offline, and replay it into a second directory.
The capture needs network access to Phoenix.
The commands use public market data and simulated orders.
A capture without book data or a confirmed fill subscription saves diagnostic tapes and fails before producing a success receipt.

```sh
npm run maker -- paper 30 .market-reps/maker/example
npm run execution:verify -- .market-reps/maker/example
npm run maker -- replay .market-reps/maker/example .market-reps/maker/example-replay
npm run execution:verify -- .market-reps/maker/example-replay
```

`maker-lock.json` freezes the policy and market rules, and `maker-events.ndjson` records delivery order.
`decisions.ndjson` explains intent generation, paper activation, withdrawal and expiry.
`quote-lifecycle.ndjson` links each quote to its accepted, filled and terminal events.
`public-fill-comparison.ndjson` records how public prints interacted with hypothetical quotes.
The verifier regenerates the three ledgers and two receipts and checks them byte for byte.
Matching receipts establish reproducibility for the supplied run.
For longer captures, `npm run maker:study -- <paper-run> <new-output-folder> <window-seconds>` compares displayed-depth, zero-queue and trade-through scenarios on the same recorded windows.

## Architecture

| Layer | Responsibility |
| --- | --- |
| [Strategy contract](strategy.ts) | Deterministic decision interface and integer-lot order intent. |
| [Phoenix market](phoenix/market.ts) | Validate venue data at the boundary and express prices and quantities in market-specific units. |
| [Phoenix tape](phoenix/tape.ts) | Record and read public books and fills with receipt time, venue cursors and explicit feed gaps. |
| [Ordered loop](event-loop.ts) | Enforce consecutive sequence numbers and monotonic receipt time across sources. |
| [Paper stream runtime](phoenix/paper-loop.ts) | Process market and timer packets, verify paper account transitions, and reconcile published funding against simulated inventory. |
| [Phoenix maker runtime](phoenix/maker-runtime.ts) | Consume ordered packets, enforce freshness and inventory bounds, and model post-only activation, expiry and paper fills. |
| [Order evidence](order-evidence.ts) | Stable quote IDs, lifecycle events and indexed outcome aggregation. |
| [Service](../../services/api/src) | Arena HTTP and MCP, private trial orchestration, funding reconciliation and wallet-approved Phoenix pilot. |

The package has no dependency on Arena, Fastify or wallet credentials.
The capture adapter and CLI supply market packets to the runtime.
Capture and offline replay feed the same runtime, with the same locked market rules and quote policy.
The live pilot shares the quoter and quote ID format with paper, then uses a separate approval and reconciliation path.
Directional trials share order intents and displayed-depth math and still use their own scheduling and accounting loop.
The directional sealed replay binds the framework source hash along with the tape, rules, contract and SDK.
Use the original engine version to reproduce seals from earlier builds.

## What remains

| Area | Evidence needed |
| --- | --- |
| One event loop from replay through live | Migrate the directional engine and wallet-approved venue adapter onto the ordered loop. Calibrate the account state machine with authoritative acks, fills and cancels. |
| Portable signal and strategy specifications | Move feature evaluation into a versioned graph with units, data dependencies and warm-up rules. Validate frozen JSON once before execution. Keep shared feature work outside per-variant loops. |
| Phoenix maker calibration | Separate FIFO from spline priority where evidence supports it. Measure placement, cancel and fill errors from matched own-order receipts under controlled observation. Public print scenarios are estimates. |
| Stronger execution and accounting | Give the runner ownership of resting orders, inventory and PnL across windows. Pin latency, fees, funding, instrument metadata and queue policy. Model cancel races and late fills and reconcile every unresolved order on restart. |
| Persistent operator runs | Add durable run IDs, cursors, state checkpoints and stop/finalize semantics. Resume from known order state and expose the same evidence through the CLI and service. |
| Venue expansion | Add another venue once it has comparable tape and account evidence. |

Monte is the reference for a shared event loop and feature graph, latency-aware simulation and packet-level inspection.
Vulcan is the reference for machine-readable run commands, resumable monitoring and strategy-specific skills.
The Monad execution guide is the reference for documenting chain-specific assumptions and preflight evidence.
[Monte](https://github.com/monad-xyz/monte#why-this-stack) · [Vulcan strategy runners](https://github.com/Ellipsis-Labs/vulcan-cli#strategies) · [Execution guide](https://github.com/thogard785/monad-execution-skills/blob/main/MONAD_EXECUTION_SKILLS.md#10-hft-agent-pre-flight--code-review-checklist)

## Agent workflows

Read the [Phoenix execution skill](skills/phoenix-execution/SKILL.md) in the checkout or call `get_phoenix_execution_skill` on the existing v0cap MCP connection.
Agents can inspect market evidence, submit draft rules, and compare replays.
The trader reviews and locks forward trials in Arena.
