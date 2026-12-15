# v0cap product and architecture review

15 December 2026.
Reviewed the working tree at `722e6b7`, including the uncommitted Arena and cohort changes, and inspected the public staging site signed out.

## Product decision

Launch a private paper strategy lab for Phoenix perps, with a public Arena for discovery.
Make the first experience a comparison a trader can understand, change and run again.
The framework supplies reproducibility, the terminal supplies the explanation, and the agent supplies an authoring interface.
These can all be views of the same experiment.

**Suggested launch copy**

> Test a trading idea on Phoenix.
> Run the original and one variation side by side with paper capital.
> See every fill, fee and funding payment we can verify.
> Keep the experiment private or publish the result.

Use “Monte-inspired framework for Solana perps” in technical conversations.
“Monte for Solana perps” as an unqualified product promise implies a trader can carry their supported strategy through research, simulation and funded trading using one runtime.
The repository demonstrates important pieces of that promise on named strategies.
The featured Arena pair cannot make that journey today.

The reason to return tomorrow is specific.
A trader should be able to ask, “Since yesterday, did this filter save more in losing trades and fees than it cost me in missed winners, at my order size?”
The answer should open the exact windows where the variants diverged and let the trader try one change.
A chart or a leaderboard on its own cannot answer that question.

## What a trader encounters

On staging I could open the Arena without a wallet, follow a pair of published SOL breakout strategies and inspect common decision times, Phoenix slots, best quotes and the age of the CoinGecko snapshot.
The directory showed four simulations during inspection.
The breakout variants had zero closed trades, while the four-second pulse had 786 closed paper trades and roughly USD 710 of realized losses.
Both types of run showed a pending round rank.
The breakout detail devoted most of the first screen to “Awaiting result” even though both strategies had already made observable decisions to hold.
That is a presentation problem with a useful answer already in the ledger. [Staging Arena](https://v0cap-staging.vercel.app/arena) · [Published comparison](https://v0cap-staging.vercel.app/arena?simulation=4cea7117ecb36b2c1042a0a3)

The terminal showed a live sampled SOL book and a broad Phoenix watchlist.
“Get started” opened instructions to copy a prompt, leave for an HTTP-capable agent and return with an approval link.
That sequence is reasonable for a developer bringing a harness.
It asks a curious trader to complete an integration before testing whether a small rule change matters.
The workspace is also a query mode of Terminal, while the market viewer is its default and the public experiment lives in Arena. [Staging terminal](https://v0cap-staging.vercel.app/terminal) · [Navigation](apps/web/app/product-nav.tsx) · [Workspace routing](apps/web/app/terminal/page.tsx)

The checkout has a better first minute available already.
In the recorded SOL momentum round, the control closed three paper trades for a net loss of USD 988.08 and the CoinGecko basis-range challenger stayed flat.
Use the recording to show one decision and its consequence immediately.
Label the tape and historical paper size, explain that staying flat also forgoes upside, and give the trader a private fork at their own size.
The staged breakout experiment tests **contract-price dispersion**, a different signal from the recorded example's **basis range**.
Give each its own hypothesis and definition. [Recorded round](apps/web/app/recorded-round.json) · [Metric catalog](packages/arena-contract/lab-metrics.ts) · [Dispersion calculation](services/api/src/sol-cohort-signals.ts)

## Capability by goal

| Goal | Working today | Distance to the advertised experience |
| --- | --- | --- |
| Replay a Phoenix strategy | Ordered books, trades, timers, funding and account events, frozen rules and byte-comparable receipts on selected paths | Give a fresh install a bundled tape and one command. Make every supported Arena version load by digest and show the tape coverage. |
| Run continuously | Server-owned runs, one feed per active market, SQLite ledgers, checkpoints, restart replay and archival. Staging served active runs. | Demonstrate sustained freshness, data-gap accounting and recovery over a published observation period. “Runs while your agent is offline” is more precise than an uptime promise. |
| Realistic paper execution | Market-specific tick, lot and fee terms, capped depth at modeled arrival, paper inventory and funding settlement on supported paths | Publish a per-family accounting contract. Show partial fills, latency, missed liquidity, funding coverage and open inventory. Measure maker fill error against own-order evidence. |
| Arena and ranking | Per-run publication, cohort comparisons, marked and realized results, decision windows | Give each rank one named meaning across web, agent and API. Explain zero trades, missing data and current versus final rank. Make completed and losing public runs easy to find. |
| Market terminal | Searchable Phoenix markets, sampled live L2, midpoint, eight visible levels per side, recorded SOL and BTC views | Let a trader jump from a run to its signal, order and fill on the exact packet, then return to the comparison. Distinguish markets that can be viewed, replayed, paper traded and promoted. |
| Bring your own agent | Scoped HTTP or MCP, guide, reviewed workspace version, owner approval, private runs, publication and revocation | Verify the hosted journey from a clean account in named harnesses. Give traders a usable browser-first start and let them attach an agent later. |
| Fund a strategy | SOL pulse has a frozen executable and an owner-approved local venue round trip. BTC maker has unsigned adapter parity. A separate maker pilot has historical venue evidence. | Qualify a named market, strategy family, order type and size against actual Phoenix orders under the promoted version. Reconcile entry, exit, fees, funding, residual exposure and recovery. |
| Private collateral | Devnet Rings deposits and withdrawals recorded. A separate local guard verifies a capped SOL allocation and return through Phoenix. | Demonstrate the whole path on one supported network and asset. Name who can observe each leg before offering it to users. |
| SDKs | Installable TypeScript engine package and a separate service contract | Stabilize the hosted run and evidence API, ship its TypeScript client and a research-oriented Python client. Add Go with a concrete service consumer. |

## Follow one experiment through the code

| Layer | Where to read | What it owns |
| --- | --- | --- |
| Web | [Home](apps/web/app/page.tsx), [Arena](apps/web/app/arena-board.tsx), [workspace](apps/web/app/thesis-panel.tsx), [docs](apps/web/app/docs/page.tsx) | Next.js renders public discovery, strategy prompts, market views and owner workflows. A server snapshot seeds the Arena and client updates follow. The web app also computes some ranks. |
| Shared vocabulary | [Arena contract](packages/arena-contract/index.ts), [lab drafts](packages/arena-contract/strategy-lab.ts), [metrics](packages/arena-contract/lab-metrics.ts) | Types and definitions for instruments, drafts, metric units and lookbacks, reports and published results. A rule fingerprint identifies its parameters. |
| Owner and agent | [Fastify entry](services/api/src/server.ts), [thesis routes](services/api/src/thesis.ts), [connection store](services/api/src/thesis-store.ts), [MCP protocol](services/api/src/thesis-mcp-protocol.ts) | Authenticate the owner or scoped agent, approve paper size and market, draft variants, lock a reviewed revision, start/stop runs and authorize publication. HTTP and MCP reach shared service operations. |
| Market inputs | [Phoenix tape](packages/execution/phoenix/tape.ts), [continuous feed](services/api/src/continuous-feed.ts), [cross-venue context](services/api/src/perp-context.ts), [funding tape](services/api/src/phoenix-funding-tape.ts) | Phoenix supplies the tradable book, public prints, venue rules and settlements. CoinGecko adds point-in-time research context. The worker preserves receipt order, venue identifiers, gaps and separate funding effective times. |
| Decisions | [Ordered loop](packages/execution/event-loop.ts), [graph compiler](packages/execution/phoenix/signal-graph.ts), [directional runtime](services/api/src/directional-shadow.ts), [maker program](packages/execution/phoenix/maker-program.ts) | Validate packet order, evaluate signals, apply policy and emit integer-lot intents. Different strategy paths share different portions of this layer. |
| Execution and accounting | [Directional loop](packages/execution/directional-loop.ts), [paper maker](packages/execution/phoenix/paper-loop.ts), [order journal](packages/execution/order-journal.ts), [SOL settlement](services/api/src/sol-settlement.ts) | Model or observe acceptance and fills, track available size and position, charge fees and apply funding. The adapter determines whether the account event came from a simulator or the venue. |
| Evidence and operations | [Continuous worker](services/api/src/continuous-paper.ts), [paper archive](services/api/src/paper-archive.ts), [replay seal](services/api/src/replay-seal.ts), [public board](services/api/src/simulation-board.ts) | Store market packets once per stream, index per-run decisions, restore from checksummed checkpoints, maintain history and expose owner-selected results. A run ID identifies a particular experiment on particular data. |
| Promotion | [Freezing](services/api/src/frozen-executable.ts), [SOL artifact](services/api/src/sol-artifact.ts), [promotion](services/api/src/sol-promotion.ts), [worker](services/api/src/sol-worker.ts) | Bundle an approved program, hash its bytes and manifest, verify on load, bind an owner approval and journal submission and settlement. This executable digest is a stronger identity than a rule fingerprint or a run ID. |

For a normal agent-authored directional run, the trader approves a market and virtual size, the agent submits a control and challenger, and the service checks the reviewed version at start.
The worker fetches current instrument rules and subscribes to the market.
It evaluates both variants on the same received data, prices an intent against visible depth at modeled arrival, and persists the decision and account changes.
A published row is a filtered view of that private run.
Publishing both legs of the featured pair also makes its aligned decision windows available publicly.
That disclosure can reveal behavior even when the source and private prompt stay undisclosed. [Agent guide](apps/web/app/agents.md/route.ts) · [Publication and public evidence routes](services/api/src/thesis.ts)

The staging design places the API, connector and scheduler in one Tokyo ECS task with a single SQLite writer on attached block storage behind the Vercel frontend.
A process restart and a lost host are different recovery cases.
The local infrastructure directory includes volume backup and restore tooling and records a December 14 restore.
It is ignored by Git in this checkout, as are the large local evidence archives.
Release provenance and fixture distribution need explicit ownership if an outside developer is to reproduce the framework from a clone. [Staging design](infra/paper-staging/README.md) · [Restore record](infra/paper-staging/full-backup/RESTORE.md) · [Repository exclusions](.gitignore)

## How close the framework is to Monte

Monte's valuable property is that a feature means the same thing to the researcher, simulator, live actor and operator.
Its Python layer declares configurations and supports research.
Its Rust runtime orders packets, updates the market and dependency graph, runs actors after their inputs settle and handles strategy execution.
It also documents model differences between order-by-order and aggregated books, feed and order latency, recording and backfill, and operator visibility.
The relevant comparison is consistency of behavior at each boundary. [Monte framework](https://github.com/monad-xyz/monte) · [Signals](https://www.monte.trade/concepts/signals) · [Packet lifecycle](https://www.monte.trade/architecture/packet-lifecycle)

**v0cap has a real graph.**
The builder lowers momentum, breakout, rebound, imbalance and flow drafts into nodes and can reuse common inputs across variants.
The compiler validates supported operations and earlier dependencies, freezes and hashes the specification, and returns numeric, Boolean or missing values per node.
It supports recorded metrics and conjunctions, with price-for-size available in graph v4.
The directional shadow runner compiles the combined graph, evaluates it and records signal evidence.
The historical lab also calls the compiler, although it constructs a graph per draft.
That is substantial reusable infrastructure. [Graph builder](packages/execution/phoenix/strategy-graph.ts) · [Compiler and evaluation](packages/execution/phoenix/signal-graph.ts) · [Historical evaluation](services/api/src/strategy-evaluation.ts)

**The featured strategies expose the architectural split.**
The graphs for the general lab include an eight-second prior-high operation.
The featured pair evaluates a prior 15-minute high once per minute and adds an optional 12 bps gate over eight fresh contract prices.
Those are legitimately different strategies.
The problem is that choosing the preset selects a different evaluator, fill scheduler, position ledger and funding implementation in the API service.
The lock stores rule names, a protocol string and source parameters, then recovery calls the installed implementation for those names.
It does not load the executable bytes that created the original decisions.
A code change under that protocol can change historical replay.
A trader cannot take this published challenger, change 12 bps to 15 bps as an ordinary graph parameter, and promote the resulting artifact. [Protocol dispatch and lock](services/api/src/continuous-paper.ts) · [Preset signal logic](services/api/src/sol-cohort-signals.ts) · [Preset account and fills](services/api/src/sol-cohort-paper.ts) · [Eligible SOL artifact](services/api/src/sol-artifact.ts)

| Path | Reuse and evidence | Boundary |
| --- | --- | --- |
| General directional lab | Historical evaluator and continuous shadow share graph definitions and execution primitives. Captured BTC shadow reproduced byte for byte. | Historical windows, continuing account and funded adapter have different orchestration. A graph hash alone does not pin the entire executable. |
| Featured SOL pair and ten-strategy cohort | Shared clock, market data, point-in-time CoinGecko context, alignment evidence and venue math | Separate named rules and account implementation. Pair and ten-way preset also have special workspace requirements. |
| SOL four-second pulse | Digest identifies bundled executable and terms. Paper run, owner approval, local settlement and recovery exercised. | One momentum rule without extra conditions, one lot, bounded entry and reduce-only exit. The size and order policy are materially different from an arbitrary Arena allocation. |
| BTC maker and SOL maker pilot | Frozen BTC maker agreed across recorded paper, replay and unsigned preparation. SOL pilot has shared quote decisions, journal and some observed account evidence. | BTC fixture parity and SOL pilot observations cover different configurations. Neither certifies every maker fill assumption or a promoted Arena winner on mainnet. |
| Grid, EMA, RSI and TWAP | Paper execution presets, archive readers, resumable ledgers and size-aware execution studies | Separate decision programs or schedules with different accounting coverage. The EMA report explicitly ends before funding. |

Graphs should own reusable market features, freshness, units, declared dependencies and signal validity.
Stateful actors should own order intents, inventory constraints, timers and exit policy.
Venue adapters should own matching assumptions or actual submission and reconciliation.
The journal should own account transitions.
Trying to express a partial-fill/cancel race or a wallet approval as a signal node would make both systems harder to verify.

For the shared runtime, start with deterministic evaluation in dependency order and an explicit missing-data reason.
Monte's change-driven propagation and subscription scheduling become worthwhile when profiling shows repeated feature work across many variants.
The urgent savings here come from removing duplicate meanings for the same strategy, position or score.
Keep TypeScript as the reference engine while it meets measured lag and replay-throughput targets.
Consider an offchain Rust core if profiling justifies it and the same archived inputs produce the same decisions through both implementations. [Monte object configuration](https://www.monte.trade/architecture/object-configuration) · [v0cap ordered loop](packages/execution/event-loop.ts)

## What Rust actually does

Both Rust crates compile Solana programs using Pinocchio.
The offchain signal graph, paper matching, scheduler, API, SDK and web UI are TypeScript.
The Rust boundary exists because authorization over real funds must hold when an offchain process sends an instruction.

**`programs/sol-canary` is a one-use trading permission.**
The owner initializes a grant with a designated relay, bound accounts, price limits and a deadline.
A program-derived authority can issue a tightly constrained Phoenix immediate-or-cancel order for one SOL-PERP base lot.
The program checks the venue and accounts, reads the best quotes and position through Hawkeye, constrains slot validity and enforces the transition from flat to one lot and back to flat.
The exit is reduce-only and cannot be invoked until the holding interval passes.
The strategy and its momentum signal run offchain.
“Canary” means a deliberately small first trade that exercises the execution path with bounded authority. [Onchain canary](programs/sol-canary/src/lib.rs) · [Offchain SOL program](packages/execution/phoenix/sol-program.ts) · [Deployment verification](services/api/src/sol-canary-release.ts)

**`programs/collateral-release` is a separate allocation permission.**
An owner binds a salted commitment, relay, amount, expiry and permitted Phoenix program.
The vault can credit a dedicated trader once and verify the collateral delta, then withdraw the approved amount to the owner and verify the return.
The owner can recover an unused allocation.
This guard neither generates trading signals nor encrypts balances.
It also checks an exact return amount, so a flat collateral-transfer rehearsal leaves the economic case of returning residual capital after trading P&L and costs to be demonstrated. [Collateral guard](programs/collateral-release/src/lib.rs) · [Offchain review](services/api/src/collateral-vault.ts) · [Local venue rehearsal](services/api/src/local/verify-collateral-release.ts)

## What “private” can mean

| Information | Who can see it today |
| --- | --- |
| Unpublished strategies, prompts and runs | The authorized owner and scoped agent, the operator running the hosted worker, and the agent provider for material sent to it. Workspace access control protects against other traders. |
| Published comparison | Public readers see selected results, attribution and, for the explicitly published pair, time-aligned market and action evidence. Publication can be withdrawn from v0cap. Previously observed information can persist elsewhere. |
| Shielded balance inside a ring | The ring protects the private balance according to its mode and key policy. v0cap's demonstrated ring flow uses a disposable devnet wallet. |
| Deposit, withdrawal and Phoenix activity | Public legs expose amounts, timing and destination information. Phoenix orders, fills and trader activity can be correlated. The current workflow gives no general guarantee of hidden execution or operator-blind strategy IP. |

Helius documents the **default permissionless ring on mainnet and devnet**.
Its current Custom Rings integration guide says that product is under audit and targets January 2027.
The custom rollout and the default ring deployment are separate facts.
A default ring might satisfy a requirement to hide the balance left in the ring, subject to verified asset, wallet custody and public-withdrawal support.
Counterparty anonymity or custom policy is a different requirement. [Helius Rings and visibility](https://www.helius.dev/privacy) · [Custom Rings status](https://www.helius.dev/docs/privacy/integration/custom-ring)

At finalized devnet slot 533109817, I ran both v0cap probes.
The configured ring accounts verified and the configured Phoenix beta destination returned `absent`.
The repository records an earlier 0.004 SOL devnet re-shield and decrypted balance reconciliation.
I separately reproduced a 0.004 SOL local Phoenix collateral release and return, including duplicate-release rejection and rollback on failed sync.
These observations cover different environments.
The missing receipt links one owner's ring withdrawal, venue credit, bounded strategy execution, venue withdrawal after costs and re-shielded remainder on a common supported deployment. [Rings probe](services/api/src/privacy-rings.ts) · [Phoenix destination probe](services/api/src/phoenix-devnet.ts) · [Recorded rehearsal](plan.md#strategy-bound-collateral-rehearsal)

## Ranking and data fidelity

The public directory ranks eligible published rows by USD P&L within a cohort.
Continuous runs qualify for that final rank after stopping flat with closed trades and complete funding.
The paired comparison separately ranks marked net P&L at the same book timestamp and divides by the paper allocation to display return.
The chart shows realized paper P&L.
The public continuous row currently emits null drawdown, and the paired calculation emits null net for a variant with zero fills, including the deliberate cash benchmark.
A valid decision to hold cash and an unavailable valuation therefore look alike.
The stop path snapshots current state and removes the run, so stopping with exposure also has different consequences from a confirmed close. [Directory rank](apps/web/app/simulation-directory.tsx) · [Marked comparison](apps/web/app/experiment-comparison.tsx) · [Worker summaries and stop](services/api/src/continuous-paper.ts)

Put score calculation on the server and give each field an explicit meaning.
For an active cohort, compare marked equity changes after fees and settled funding under the same starting virtual equity, instrument, clock and execution assumptions.
Display notional separately from virtual equity when leverage is introduced.
Show realized P&L, open exposure, drawdown basis, window coverage, closed trades and missing funding alongside that score.
After warm-up, an intentional flat cash control with complete data has zero return.
An unpriced open position or missing settlement has an unavailable score with a reason.
Show final rank after reconciliation and disclose that a public board contains owner-selected publications.
Private cohorts remain the place to evaluate all attempted variants, including losers.

The terminal samples a fresh HTTP book, waits two seconds after a request to refresh, keeps up to 120 samples and displays eight levels per side.
SOL and BTC have public recorded chart fixtures.
The worker has a separate capture feed.
For an execution question, open the book, source ages, gate values, intent, modeled arrival, fill or skip and fees that the worker actually recorded.
Show the current live book as a separate time context.
Monte's viewer connects strategy health, orders, positions and controls to market ladders.
JTX's fill receipts are the useful design reference for explaining what a trader actually paid. [Terminal reader](services/api/src/terminal-graph.ts) · [Browser sampler](apps/web/app/terminal/market-viewer.tsx) · [Monte LiveViewer](https://github.com/monad-xyz/monte/blob/main/docs/core-workflow/live-viewer/README.md) · [JTX](https://jtx.com/)

CoinGecko is valuable where it changes a decision.
The derivatives adapter takes one contract per exchange and up to eight by open interest, preserving source timestamps.
The featured gate requires eight distinct usable prices within its freshness window.
Older spot-confirmation paths use different observations, including pool candles.
Execute and mark using the specified Phoenix policy, show when the external observation arrived, and keep “signal blocked”, “no liquidity” and “data missing” distinct.
A deterministic replay proves what the model did with what it saw.
Fill accuracy requires comparison with observed own orders by order type, size and liquidity regime.
Use matched fills, missed fills, invented fills, abstentions and timing error, especially where displayed L2 cannot reveal exact priority. [CoinGecko adapter](services/api/src/perp-context.ts) · [Phoenix matching model](packages/execution/phoenix/maker-matching.ts) · [Blind maker scoring](services/api/src/blind-maker-score.ts)

## SDK and documentation decisions

**TypeScript today** is a usable engine SDK.
It exports graph building and evaluation, ordered streams, replay, directional and maker primitives, a journal, grid and TA runners, price-for-size and TWAP.
I packed version 0.1.0 and ran its compiled replay CLI against a saved BTC archive using the installed dependencies.
Its public entry point lacks a hosted client for pairing an agent, authoring a workspace, freezing a version, starting/stopping a run, streaming status, reading the ledger and publishing.
The guide's canonical maker recording lives in an ignored local directory.
A clean developer quickstart needs a small distributed recording, an expected receipt and a second example against a private hosted paper workspace. [SDK exports](packages/sdk/index.ts) · [Package contract](packages/sdk/package.json) · [Guide](packages/sdk/GUIDE.md)

**Python** earns its place for notebooks, parameter sweeps, out-of-sample comparisons and analysis of packet-aligned fills and decisions.
Give it typed definitions, validation, submit/replay/start/follow/stop, paginated evidence and tabular export.
Have a notebook submit the same canonical version as TypeScript and reproduce a known decision and cost breakdown.
If offline execution becomes necessary, call the reference runtime through a stable boundary.
Independent Python fill math would recreate the parity problem.

**Go** earns its place for a service operating many strategies or accounts, consuming a resumable event stream, reconciling run status into an existing system, or supervising a self-hosted worker.
Build a thin client over the same versioned API when the first such integration exists.
Multi-language support does not require three strategy engines.
Ellipsis already supplies the venue SDK.
v0cap's distinct contract is strategy identity, experiments, execution policy and evidence. [Rise SDK](https://github.com/Ellipsis-Labs/rise-public) · [Monte configuration boundary](https://www.monte.trade/architecture/object-configuration)

Keep three documentation entry points.
The trader gets one worked comparison with a divergence and a receipt.
The agent gets machine-readable capabilities, auth, idempotent operations and recoverable errors.
The framework developer gets a clean install, a deterministic tape and a venue semantics reference.
The Monad guide is a model for documenting execution assumptions specific to a chain.
For Solana/Phoenix, expand the existing skill around lots and rounding, book and spline priority, slot versus receipt time, transaction expiry, settlement finality and restart reconciliation.
Link each supported configuration to a runnable example and a dated result. [Current trader docs](apps/web/app/docs/page.tsx) · [Agent guide](apps/web/app/agents.md/route.ts) · [Phoenix execution skill](packages/execution/skills/phoenix-execution/SKILL.md) · [Monad execution guide](https://github.com/thogard785/monad-execution-skills/blob/main/MONAD_EXECUTION_SKILLS.md)

## Delivery order

1. **Make one paper experiment self-service.** Lead with a completed divergence and its explanation.
   Let a signed-out visitor change one parameter on a recording, see the result, then sign in to keep a private forward pair running.
   Offer BYOA from that same experiment.
   Measure time to first explained difference, private run starts and next-day returns.
   HyperSim's useful pattern is an immediately legible list of simulations, variants, costs of interpretation and stopped runs.
   Its counters measure simulations and setups, which cannot establish distinct users acquired in five days. [HyperSim](https://senpi.ai/hypersim)
2. **Make the featured pair portable.** Add declared closed-bar, prior-high and cross-venue dispersion features.
   Bind the actor's timing, sizing, price cap, exits and accounting policy into one version.
   Replay the existing pair's tape through old and new implementations and account for each difference in signals, skips, lots, fees, funding and marked equity.
   Preserve readers for existing runs.
   Switch the preset only after the evidence agrees or an intentional behavior change has a new version.
3. **Give every view the same answer.** Serve ranks, score eligibility, last good mark and missing-data reasons from the backend.
   Link a ranked result to a decision receipt that works from the workspace, Arena, terminal and agent.
   Verify cash, an open losing position, a stale feed, late funding and a stopped run all present intelligibly.
4. **Qualify the paper service for strangers.** Walk a fresh trader and a real external agent through approval, replay, continuous paper, reconnect, stop, publish and withdraw.
   Verify isolation with a second owner and loss of access after revocation.
   Rehearse worker restart and restore with separate data and observe packet lag, missed windows and funding coverage over sustained operation.
   A green HTTP health endpoint alone measures process availability.
5. **Qualify one funded configuration.** Start with the exact supported SOL artifact and documented size.
   Demonstrate approval, venue-confirmed entry and exit, fee/funding accounting, recovery from an unknown submission outcome and a final reconciled balance.
   Maintain a capability table keyed by venue, instrument, rule family and order type.
   Add shielded funding only after the common-network collateral round trip is independently evidenced.
   Keep the existing BTC and SOL parity recordings as release regressions.
6. **Broaden from demonstrated use.** Release the TypeScript hosted client, then Python against the same conformance fixture.
   Add Go with a named consumer, additional venues with equivalent evidence, and a faster runtime when measured load warrants it.

The durable product asset is the trader's private history of hypotheses, exact revisions, counterfactual decisions and observed outcomes at their size.
Let them export that history and drive it from their own agent.
Each new experiment then improves the next decision they can make with v0cap.

## Verification scope

| Checked in this review | Observed result |
| --- | --- |
| Workspace typecheck | All configured workspace typechecks passed. |
| Packaged TypeScript replay | Compiled CLI reproduced the recorded BTC maker receipt, including 45 quote activations, four modeled fills and four funding observations. |
| BTC directional archive | Byte-for-byte parity over 698 decisions, 10 intents and 10 account events. Both variants ended flat. |
| BTC frozen maker through local venue preparation | Identical decision hashes across paper, replay and unsigned preparation on 548 market events. LiteSVM accepted 26 unsigned transactions. |
| SOL promotion through API and local venue | Local owner selected the frozen digest. Agent publication/promotion denial and owner publication/withdrawal assertions passed. Worker was killed after execution before the RPC reply, recovered, and closed the one-lot position with two local test signatures total. |
| SOL maker journal and BTC EMA | SOL one-lot routing and a partial-fill/cancel fixture recovered after restart. The bundled EMA processed 548 packets, recorded one modeled fill and retained ten open base lots with pre-funding P&L. |
| Collateral and chain state | Local capped release credited and returned 4,000,000 lamports. Separate read-only RPC probes checked the configured devnet accounts. |
| Public experience | Staging Arena, published pair, terminal and agent onboarding dialog inspected. The apex domain could not be verified in this session. |

The review did not sign in as a new hosted owner, measure a continuous uptime interval, independently audit the contracts or submit a public-network transaction.
The external checks used public reads, and venue transaction tests used local fixture balances.
For the local Rise generated-exchange tests, Eternal, Ember, Hawkeye **and Flight** program binaries were required.
The source and staging observations describe their respective environments and do not establish that staging runs every uncommitted change in the checkout.
