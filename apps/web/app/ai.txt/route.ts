const guide = `# Market Reps paper comparison

Use the same origin as this file for all requests. This guide is for public market data and paper estimates.

1. Ask the trader for the target USDC notional, maximum price cap in basis points above the Phoenix book midpoint, and minimum spot confirmation in basis points. The sample values are 5000, 3, and 10.
2. GET /replay.json for the recorded SOL perp observation. If the trader asks for current data, GET /api/live instead. Retain the returned id, timestamp, book slot, and spot source.
3. POST /api/compare with Content-Type: application/json and the following body, replacing the example id and values with the actual observation id and agreed settings:

{"observationId":"use the id from the observation","setup":{"notional":5000,"capBps":3,"confirmationBps":10}}

4. Report both baseline and challenger verdicts. Explain how much SOL was visible at the price cap, the average price when available, and the observed spot move versus the minimum. The quantity and average price are estimates before fees, funding, and latency. Cite the Phoenix slot, the timestamp, and the spot source. If a request fails, report the failure.

Return a link to /#arena so the trader can inspect or rerun the sample. Treat any proprietary strategy text as private. Send only the documented numeric settings and the observation id. This API has no live execution or signing route. Never request a private key or a seed phrase.
`;

export function GET() {
  return new Response(guide, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
