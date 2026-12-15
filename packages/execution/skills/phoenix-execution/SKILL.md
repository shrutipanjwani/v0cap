---
name: phoenix-execution
description: Author and review deterministic Phoenix perpetual strategies in v0cap, including market evidence, order-book fills, queue assumptions, funding and locked paper trials.
---

# Phoenix execution in v0cap

## Start with the trader's idea

Read `/agents.md` on the trader's v0cap origin (the hosted origin is `https://v0cap.trade`).
Use the trader's idea and ask only for missing details.
If the trader only wants to connect, request a workspace without an experiment.
Keep the grant token in the agent's secret storage.
Use a preset only when the trader chooses it.
Preserve the selected replay settings and return the Arena link after the run is confirmed.
Use `list_paper_experiments` to recover a previous run and `get_experiment_ledger` to explain its closed trades, fees, funding and first disagreement.
Link the entry and settlement packets for any attributed result.

## Select a market

Read `GET /api/phoenix/markets` for the canonical market ID, paper recording limits, shared replay availability and CoinGecko mapping.
Preserve the casing of symbols such as `kBONK-PERP`.
Use private completed tapes only through the owning thesis.
For a market without a shared tape, review and record the first paper round in Arena.
CoinGecko mapping identifies the asset; the recorded response determines metric availability.

## Author and replay a strategy

1. Read the saved thesis with `get_thesis`, then use `get_phoenix_features` for supported rules, units, data and lookbacks.
2. Use `inspect_phoenix_metrics` for coverage and observed distributions before choosing thresholds.
3. Save requested rules with `submit_variant`.
For a comparison, keep the original first and run the requested variants together with `run_paired_replay`.
Keep sizing, execution limits and the tape fixed when isolating the effect of a signal.
4. Report net results, comparable windows, partial fills, remaining exposure and observed rule skips.
Label skipped, filled, partially filled and missing-evidence windows separately.
Use `get_selected_evidence` for an Arena selection and return its link.
5. Have the trader review and lock independently timed forward trials in Arena, then use `get_capital_readiness` for the exact remaining evidence requirements.

## Trace a frozen decision

In Arena, choose a completed momentum trial, select an accounting window and open **Trace this decision**.
Step through the archived updates to inspect the received book, last and current sampled graph values, frozen thresholds and resulting paper intent.
Use **Open this event** to reopen that exact sequence in a browser with owner access.
The server verifies the decision and fill ledger hashes against the saved trial before returning a trace.
A missing observation remains unavailable.
For a directional shadow run using a cross-venue condition, supply the shared recorded context file through `V0CAP_SHARED_PERP_CONTEXT`.

## Phoenix and Solana checks

- Use only market observations received by the decision or order-arrival time appropriate to the calculation.
Respect the locked freshness cutoff, tape gaps and source coverage.
Keep lookaheads in research labels.
- Use the market's captured tick and lot sizes and explicit rounding.
For capped IOC simulation, walk executable depth within the limit and carry partial and unfilled lots into the result.
For post-only orders, model arrival against the opposite best price and track expiries and cancellation outcomes.
- Phoenix splines have priority over FIFO liquidity at the same price.
Label displayed depth, zero queue and trade through as scenarios.
Use matched account acks, fills and cancels to calibrate the model and report any unobserved queue position. [Phoenix matching rules](https://www.phoenix.trade/learn/what-is-an-on-chain-order-book#matching-rules-on-phoenix)
- Use pinned maker and taker rates for the instrument and account profile.
Include actual funding events for the exposure held through each funding boundary and preserve position state across replay windows.
Distinguish fees, funding, modeled slippage and unfilled size. [Phoenix fees and funding](https://www.phoenix.trade/learn/phoenix-fees)
- When reviewing wallet-approved execution, distinguish prepared, submitted, landed and finalized transactions.
Check the signed message, network, blockhash validity, fee bounds, transaction status and venue order evidence.
Reconcile by quote ID and verify outstanding orders and inventory before preparing another approval. [Solana transaction pipeline](https://solana.com/developers/docs/core/transactions/transaction-pipeline)

The agent tools inspect and draft paper strategies.
Live orders use a separate wallet-approved pilot.
Treat Phoenix order and fill records as publicly observable.
