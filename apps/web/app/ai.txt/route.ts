const guide = `# v0cap.trade paper comparison

For a SOL breakout comparison, read /agents.md on this origin. Carry the proposed limits and size into the first approval, or launch directly on a matching paper grant. Return the experiment’s private Arena link.

Use the same origin as this file for all requests. This guide is for public market data and paper estimates.

1. Ask the trader for the target USDC notional, maximum price cap in basis points above the Phoenix book midpoint, and minimum spot confirmation in basis points. The sample values are 5000, 3, and 10.
2. GET /replay.json for the recorded SOL perp observation. If the trader asks for current data, GET /api/live instead. Retain the returned id, timestamp, book slot, and spot source.
3. POST /api/compare with Content-Type: application/json and the following body, replacing the example id and values with the actual observation id and agreed settings:

{"observationId":"use the id from the observation","setup":{"notional":5000,"capBps":3,"confirmationBps":10}}

4. Report both baseline and challenger verdicts. Explain how much SOL was visible at the price cap, the average price when available, and the observed spot move versus the minimum. The quantity and average price are estimates before fees, funding, and latency. Cite the Phoenix slot, the timestamp, and the spot source. If a request fails, report the failure.

Return a link to /terminal so the trader can inspect or rerun the sample. Treat any proprietary strategy text as private. Send only the documented numeric settings and the observation id. This API has no live execution or signing route. Never request a private key or a seed phrase.

## Work on a saved thesis

Ask the trader to open /terminal?view=workspace&start=agent#saved-thesis, save their thesis and target order size, and use Connect agent to copy the scoped MCP connection command for Claude Code or Codex.
When the trader says they selected a skip or asks why this entry skipped, use get_selected_evidence first. Explain the recorded reason and conditions and include the returned Arena link.
Use get_phoenix_features with symbol from get_thesis and window recorded to read the evidence, supported base rules, and metric catalog.
Use inspect_phoenix_metrics to check coverage and sampled quantiles for the metrics that test the trader's thesis.
Realized volatility uses fresh one-second Phoenix midpoint samples.
Mark-to-index basis uses the Phoenix mark and its oracle index from the same market-stats update, and may be unavailable on older tapes.
Use get_thesis to find a completed round ID and pass it as roundId to the feature, metric inspection, or paired replay tool when researching that tape.
Keep the next forward round independent of any tape used to choose rules.
Use submit_variant with a name, a plain-language hypothesis, and rules_json containing kind and threshold.
For a challenger, add a stable variantId and optional conditions using supported metric IDs, thresholds, comparison operators, and lookbacks.
After submitting a baseline and one to four challengers, run run_paired_replay to compare them on the same recorded tape.
Use get_thesis to read the latest proposals and forward trial status.
Summarize comparable windows, realized paper P&L after modeled taker fees, skips, entry fill rates, and leftover exit exposure.
The browser shows proposals and replay results as the server saves them.
The owner locks the reviewed rules for a fresh paper trial in the browser.
Treat the results as evidence about the sampled windows.
`;

export function GET() {
  return new Response(guide, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
