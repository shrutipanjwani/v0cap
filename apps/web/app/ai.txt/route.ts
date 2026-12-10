const guide = `# v0cap.trade paper comparison

Use the same origin as this file for all requests. This guide is for public market data and paper estimates.

1. Ask the trader for the target USDC notional, maximum price cap in basis points above the Phoenix book midpoint, and minimum spot confirmation in basis points. The sample values are 5000, 3, and 10.
2. GET /replay.json for the recorded SOL perp observation. If the trader asks for current data, GET /api/live instead. Retain the returned id, timestamp, book slot, and spot source.
3. POST /api/compare with Content-Type: application/json and the following body, replacing the example id and values with the actual observation id and agreed settings:

{"observationId":"use the id from the observation","setup":{"notional":5000,"capBps":3,"confirmationBps":10}}

4. Report both baseline and challenger verdicts. Explain how much SOL was visible at the price cap, the average price when available, and the observed spot move versus the minimum. The quantity and average price are estimates before fees, funding, and latency. Cite the Phoenix slot, the timestamp, and the spot source. If a request fails, report the failure.

Return a link to /#arena so the trader can inspect or rerun the sample. Treat any proprietary strategy text as private. Send only the documented numeric settings and the observation id. This API has no live execution or signing route. Never request a private key or a seed phrase.

## Work on a saved thesis

Ask the trader to open /#saved-thesis, save their thesis and target order size, and use Connect Claude Code to install the local v0cap MCP connection.
If the tools are available, use get_phoenix_features with symbol SOL-PERP and window recorded to read the evidence and supported rule families.
Use submit_variant once per rule family with name and rules_json containing kind and threshold.
After submitting two to five distinct rule families, run run_paired_replay to compare them on the same recorded tape.
Use get_thesis to read the latest proposals and forward trial status.
Summarize the number of comparable windows, realized paper P&L after modeled taker fees, and which variants stayed flat.
The browser shows proposals and replay results as the server saves them.
The owner locks the reviewed rules for a fresh paper trial in the browser.
Treat the results as evidence about the sampled windows.
`;

export function GET() {
  return new Response(guide, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
