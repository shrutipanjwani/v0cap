# A private strategy lab *for perps.*

An algorithmic trading framework for Solana perps.
Your strategies trade virtual money against Phoenix’s live order book 24/7, with real prices, fees and funding.
Rank the simulations and choose which strategies your agent trades with real funds.

Phoenix is the first venue.
Arena is the experience on top of it.

[Open Arena](https://v0cap.trade/arena) · [Strategy library](https://v0cap.trade/strategies) · [Signal graph](https://v0cap.trade/terminal?view=signals&decision=1796891864349) · [Quick start](#quick-start) · [Documentation](https://v0cap.trade/docs)

[![Arena showing paper returns over 24 hours and the ranked simulations](docs/images/arena.png)](https://v0cap.trade/arena)
*Local Arena snapshot with 17 paper simulations.
The hosted leaderboard shows its own running simulations.*

## One strategy, six versions

Ask [your agent](https://v0cap.trade/connections) to run a comparison.

> Buy SOL when it breaks its prior 15-minute high.
> Skip the entry if cross-venue price dispersion exceeds 12 bps.
> Run five variations so I can see whether changing that limit helps.
> Use $1,000 paper per strategy.

1. Approve paper access for your agent.
   The original and five variants start on the same market update.
2. In **Your strategies**, compare 12 bps with 5, 8, 10, 15 and 20 bps.
   Check net P&L, fills, fees and drawdown at the same size.
3. Open a fill to inspect the market inputs and rule values at that packet.
   Keep the run in your workspace, list only its score, or publish a supported strategy for others to fork.

![SOL breakout workspace with six dispersion limits, paper P&L, positions and fees](docs/images/workspace.png)

In this local paper run, the 12 bps original closed two trades for **+$7.04** after fees.
The 5 bps version closed two for **+$3.59**.
The stricter rule trailed by $3.45.
Two trades are too few to declare a winner.

On [v0cap.trade](https://v0cap.trade), anyone can browse Arena, explore Markets and inspect the recorded decision.
Private workspaces and agent approvals are invite-only.
The hosted Arena currently supports paper trading.

## From replay to live markets

> The code you simulate has to be the exact code you run live.
> No rewrite in between.
> That's where most backtests lie.

The paper worker freezes the strategy rules and executable together.
A digest identifies that version throughout the experiment.
Changing a rule creates a new version with its own history.

### Architecture

```mermaid
flowchart LR
    P[Phoenix book and trades] --> R[Recorder]
    C[CoinGecko snapshots] --> R
    R --> T[(Market tape)]
    T -->|Replay| G[Signal graph]
    R -->|Live updates| G
    G --> S[Strategy decisions]
    S -->|Order intents| E[Paper execution]
    E --> L[(Account ledger)]
    L --> A[Arena]
    S --> M[Trade decisions]
    L --> M
```

The recorder preserves packet order and receipt times.
The graph computes observations such as midpoint returns, order book imbalance and cross-venue pricing.
A rule can pass, fail or lack the data it needs.
The paper engine checks the book at order arrival and records fills, fees, positions and funding.
The ledger links these events to the decision that produced them.

## Would you have taken this SOL trade?

[Open the recorded decision](https://v0cap.trade/terminal?view=signals&decision=1796891864349) without signing in.
At 08:37:44.349 UTC, both strategies saw SOL rise **3.33 basis points in four seconds** on Phoenix.
Both cleared their 2 bps momentum threshold.
One had a second rule.

| SOL-PERP paper strategy | Additional rule | Decision | Net result for this trade |
| --- | --- | --- | ---: |
| Phoenix momentum | None | Bought 3,002.88 SOL | −$348.89 |
| Momentum + CoinGecko | Skip if cross-venue basis range exceeds 5 bps | Stayed flat at 6.65 bps | $0.00 |

![Signal graph showing Phoenix momentum passing and the CoinGecko basis check blocking the same entry](docs/images/decision.png)

This separate recorded experiment targeted $200,000 of paper exposure.
After 250 ms of modeled latency, only 3,002.88 of the requested 3,329.72 SOL filled within the price cap.
Open **Order arrivals, fills and fees** to inspect both sides of the trade.

Across the [full recording](apps/web/app/recorded-round.json), momentum closed three trades for a combined **−$988.08**.
The filtered strategy skipped all three.
What happens when the filter skips a winner?
Try the first example below.

## Quick start

Install [Node.js](https://nodejs.org/) 22.18 or newer and npm.
The first two examples run offline after installation, without a database server, wallet or API key.

```sh
git clone https://github.com/shrutipanjwani/v0cap.git
cd v0cap
npm ci
node examples/quickstart.mjs
```

### 1. Compare six versions of a SOL breakout

The [quick start](examples/quickstart.mjs) runs the paper engine on a controlled sequence of market updates.
Each version gets $1,000 and buys a break above the prior 15-minute high.
Only the maximum price dispersion across venues changes.

At packet 47, dispersion reaches **13 bps**.
The 12 bps original skips the entry.
The 15 bps variant enters.
The 5 bps variant later misses a winning trade.

| Dispersion limit | Closed trades | Fees | Net paper P&L | Difference from original |
| --- | ---: | ---: | ---: | ---: |
| 12 bps · original | 1 | $0.70 | +$8.90 | $0.00 |
| 5 bps | 0 | $0.00 | $0.00 | −$8.90 |
| 15 bps | 2 | $1.40 | −$11.79 | −$20.69 |

These three rows illustrate the trade-off on simulated inputs.
The command prints all six variants and their decisions.

### 2. Replay a recorded Phoenix order book

```sh
npm run replay:fills -- services/api/fixtures/sol-perp-execution.ndjson
```

This separate recording compares an immediate buy with six timed slices.
Both target $200,000 with a 3 bps price cap and 250 ms of modeled latency.
On this tape, the immediate order filled **5.26%** and the slices filled **71.93%**.
Compare average price, fees and the cost of leaving size unfilled in the [execution report](services/api/src/fill-replay.ts).

### 3. Start the app

From the repository root, configure the API and start it.

```sh
cp -n .env.example .env
npm run dev:api
```

In another terminal, run `npm run dev` from the same directory.
Open the [local signal graph](http://127.0.0.1:4173/terminal?view=signals&decision=1796891864349) or check [API health](http://127.0.0.1:8080/api/health).
A fresh checkout starts with an empty local Arena.
The [hosted Arena](https://v0cap.trade/arena) shows published paper runs.

For live derivatives snapshots, set `COINGECKO_ANALYST_API_KEY` in the root `.env` and restart the API.
Leave it blank for the bundled examples.
See [`.env.example`](.env.example) for optional settings.

### 4. Build a signal graph in TypeScript

Build the [SDK](packages/sdk/GUIDE.md) with `npm run build --workspace @v0cap/sdk`.
This example asks how two entry thresholds respond to the same top-five bid depth.

```ts
import { buildPhoenixStrategyGraph, compilePhoenixSignalGraph, type BookSnapshot } from '@v0cap/sdk';

const graph = buildPhoenixStrategyGraph([
  { kind: 'imbalance', variantId: 'base', threshold: 55 },
  { kind: 'imbalance', variantId: 'strict', threshold: 65 },
]);

if (!graph) throw new Error('No rules to evaluate');
const signal = compilePhoenixSignalGraph(graph);
const book = {
  slot: 1, timestamp: 0, slotIndex: 0,
  bids: [[60, 6]], asks: [[60.01, 4]],
} satisfies BookSnapshot;

console.table(signal.evaluate(book, () => undefined).outputs);
```

In this illustrative book, bids account for 60% of visible size.
The 55% rule passes and the 65% rule fails.
Both variants also check the spread.

## How CoinGecko API is used

The API server requests [perpetual tickers](https://docs.coingecko.com/reference/derivatives-tickers) and selects up to eight distinct exchanges by open interest.
It keeps the contract price, index, basis, funding rate, open interest and timestamp of the last trade.
These are periodic snapshots.
Phoenix supplies the live book.

Two different signals use that data.

- **Basis range** measures how far apart the venues' reported perp basis values are.
  This is the check that blocked the recorded entry above.
- **Price dispersion** measures the difference between the highest and lowest contract prices relative to their median.
  The SOL breakout example requires eight fresh venues before a filtered entry can qualify.

[Snapshot selection](services/api/src/perp-context.ts) · [Basis range](packages/execution/phoenix/metrics.ts) · [Price dispersion](services/api/src/sol-cohort-signals.ts) · [Data provided by CoinGecko](https://www.coingecko.com/)

## How Solana is used

Phoenix is the first Solana perp venue in the framework.
The engine records the onchain order book and Solana slot, then models what could fill against displayed liquidity at arrival.
The paper ledger tracks positions, fees and funding.
A simulated fill can differ from an exchange fill.

Solana wallet sign-in uses a signed message.
The [Rust collateral program](programs/collateral-release) binds a trading allocation to an approved strategy version.
[Privacy Rings](services/api/src/privacy-rehearsal.ts) covers a separate devnet collateral flow.
Private paper runs use workspace access controls.

[![Phoenix SOL-PERP in Markets with order book depth, recent trades and CoinGecko venue prices](docs/images/markets.png)](https://v0cap.trade/terminal)

## Repository layout

| Component | Where to start |
| --- | --- |
| Next.js app | [Arena, workspaces and Markets](apps/web/app) |
| TypeScript API | [Paper worker](services/api/src/continuous-paper.ts) and [market feed](services/api/src/continuous-feed.ts) |
| Strategy engine | [Phoenix execution](packages/execution/phoenix) and [shared contracts](packages/arena-contract) |
| TypeScript SDK | [Replay and verification guide](packages/sdk/GUIDE.md) |
| Solana programs | [Rust programs](programs) |
| Go stream checker | [Market data verification](services/marketdata/README.md) |

Run `npm run typecheck` to check the TypeScript workspaces.

## Long Tail hackathon

The repository began on December 9, 2026.
During the hackathon we built Phoenix replay and execution modeling, CoinGecko entry filters, the continuous paper worker, agent-created experiments, the public Arena, and Markets with packet-level decision inspection.
