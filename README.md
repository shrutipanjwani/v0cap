# v0cap · A private strategy lab for perps

An algorithmic trading framework for Solana perps, starting with Phoenix.
Bring your own agent, run variations against the same order book, and trace a trade back to the signal that triggered it.

[Open Arena](https://v0cap.trade/arena) · [Inspect a trade](https://v0cap.trade/terminal?view=signals&decision=1796891864349) · [Live markets](https://v0cap.trade/terminal) · [Docs](https://v0cap.trade/docs)

> The code you simulate has to be the exact code you run live.
> No rewrite in between.
> That's where most backtests lie.

That principle shapes how v0cap versions a strategy.
The paper engine freezes the rules and executable, identifies them by digest, and records the decisions they produce.
Changing a rule creates a new version.
The SOL execution path has been tested through unsigned Phoenix order preparation.
Funded mainnet trading remains unverified.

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

The order targeted $200,000 of paper exposure.
After 250 ms of modeled latency, only 3,002.88 of the requested 3,329.72 SOL filled within the price cap.
Open **Order arrivals, fills and fees** to inspect both sides of the trade.

Across the [full recording](apps/web/app/recorded-round.json), momentum closed three trades for a combined **−$988.08**.
The filtered strategy skipped all three.
That saved losses in this sample.
A stricter rule can also skip winners.

## Try your own comparison

Give [your agent](https://v0cap.trade/connections) a different question about price dispersion.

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

The public Arena, Markets and the recorded decision are open to everyone.
The hosted app currently limits new private workspaces and agent approvals to invited accounts.
You can also start with a template from the [strategy library](https://v0cap.trade/strategies).

![Strategy library with replayable ideas for Phoenix markets and their recorded results](docs/images/strategies.png)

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

[Snapshot selection](services/api/src/perp-context.ts) · [Signal calculations](services/api/src/sol-cohort-signals.ts) · [Data provided by CoinGecko](https://www.coingecko.com/)

## How Solana is used

Phoenix is the first Solana perp venue in the framework.
The engine records the onchain order book and Solana slot, then models what could fill against displayed liquidity at arrival.
The paper ledger tracks positions, fees and funding.
A simulated fill can differ from an exchange fill.

Solana wallet sign-in uses a signed message.
The [collateral release program](programs/collateral-release) and [Privacy Rings rehearsal](services/api/src/privacy-rehearsal.ts) are separate experiments.
Workspace visibility is an application control.
The privacy experiments use development environments and do not shield live Phoenix trading.

![Markets showing the Phoenix SOL-PERP order book, trades, signal graph and CoinGecko venue prices](docs/images/markets.png)

## Run locally

Use Node.js 22.18 or newer and npm.
Run these commands from the repository root.

```sh
git clone https://github.com/shrutipanjwani/v0cap.git
cd v0cap
npm ci
cp -n .env.example .env
```

### Run an offline execution comparison

This separate Phoenix fixture needs no wallet, API key or network after installation.

```sh
npm run replay:fills -- services/api/fixtures/sol-perp-execution.ndjson
```

Compare `results[].fillPct` for the same capped buy.
The immediate order filled **5.26%** and six timed slices filled **71.93%** on this tape.
Inspect average price, fees and unfilled quantity alongside the fill rate.

### Start the app

Start the API in one terminal.

```sh
npm run dev:api
```

In a second terminal, from the same directory, start Next.js.

```sh
npm run dev
```

Open [the recorded decision locally](http://127.0.0.1:4173/terminal?view=signals&decision=1796891864349) or check [API health](http://127.0.0.1:8080/api/health).
A fresh checkout starts with an empty local Arena.
Live market views require network access.

For fresh CoinGecko perpetual snapshots, put `COINGECKO_ANALYST_API_KEY` in the root `.env` and restart the API.
Leave it blank for the saved examples.
The API reads the root file directly.
If you change the backend address, set `MARKET_REPS_API_URL` in the web process environment too.
Keep credentials out of Git and browser code.

## What we built during Long Tail

The repository began on December 9, 2026.
During the hackathon we built Phoenix replay and execution modeling, CoinGecko entry filters, the continuous paper worker, agent-created experiments, the public Arena, and Markets with packet-level decision inspection.

| Component | Where to start |
| --- | --- |
| Next.js app | [Arena, workspaces and Markets](apps/web/app) |
| TypeScript API | [Paper worker](services/api/src/continuous-paper.ts) and [market feed](services/api/src/continuous-feed.ts) |
| Strategy engine | [Phoenix execution](packages/execution/phoenix) and [shared contracts](packages/arena-contract) |
| TypeScript SDK | [Replay and verification guide](packages/sdk/GUIDE.md) |
| Solana programs | [Rust programs](programs) |
| Go stream checker | [Market data verification](services/marketdata/README.md) |

Run `npm run typecheck` to check the TypeScript workspaces.
