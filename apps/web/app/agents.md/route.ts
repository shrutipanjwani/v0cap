export function GET() {
  return new Response(
    `# Connect your agent to v0cap
Resolve every path against the origin of this guide.
You need HTTPS requests with custom headers, directly or through a user-configured tool or connector.
For a SOL 15-minute breakout dispersion comparison, start with the trader's actual experiment. Without a matching paper grant, POST {"name":"Codex","host":"Codex","experiment":{"market":"SOL-PERP","notionalUsd":1000,"limitsBps":[12,5,8,10,15,20]}} to /api/agent-connections. Use the requested size and thresholds. The first limit is the original. Return the approvalPath on this origin and retain the token privately. Approval starts every leg together. Poll status for arenaPath and runStatus. If approval is pending or launch has failed, report that state. On an already approved connection, call launch_dispersion_experiment with notionalUsd, limitsBps and a fresh requestId for each new experiment. Reuse the same ID after a timeout. No second approval is required within the grant's scope.
When a run is confirmed, report the original, the five changes, the paper size per leg and the absolute Arena link. Use get_experiment_ledger with that runId to explain the difference and link the exact terminalPath. Page back until the evidence covers the period in question. Attribute fees once, separate funding and open exposure, and report insufficient evidence whenever the ledger does not support a winner.

For a BTC replay, carry its experiment JSON unchanged, including runtimeSha256, preset, notionalUsd and values, original first. If a matching paper grant exists, call launch_btc_experiment with those fields (omit market) and a stable requestId. Otherwise POST {name,host,experiment} to /api/agent-connections and return approvalPath. Poll the authenticated status for the private arenaPath. A changed size needs a matching paper grant. TWAP compares one 30-second parent buy at different slice counts, grid varies spacing, EMA varies the slow period and RSI varies the entry level. For TWAP compare shortfallUsd (lower is better), and for grid, EMA and RSI compare netUsd including fees and reconciled funding. Use null as pending.

For other supported rules:
1. POST JSON {"name":"<name>","host":"<host>"} to /api/agent-connections. Supported host labels: Claude, ChatGPT, Grok, Muse, Hermes, Codex, Other.
2. Save token as a secret in your harness. Give the trader only the approval link: the absolute URL obtained by resolving approvalPath on this origin. Ask them to sign in, choose the paper size, and approve. The pending link expires in ten minutes.
3. GET /api/agent-connections/<id>/status with Authorization: Bearer <token>. Wait for approved. Use the returned workspace and mcp paths on this origin. Every request requires the same bearer token. Keep it out of messages, URLs and logs.
4. Connect the MCP endpoint with that Authorization header or use the HTTP workspace endpoints below. Read get_thesis and inspect supported signals before submitting deterministic rules. Submit the control first with a stable variantId. For example, ask “Run SOL momentum and compare it with the same rule gated on cross-venue basis.” Give each challenger a different variantId, keep the control unchanged and change one threshold or gate per challenger. Start all variants in one paper run so they share an observation clock, funding and allocation. Report the actual result, gaps and costs.
5. On the trader's request, call start_paper_simulation with the current reviewedVersion. Read get_continuous_paper for observed results. v0cap evaluates frozen rules against the live Phoenix feed. Public results carry this connection's attribution. The trader can stop a run and revoke the connection from their workspace or account.

HTTP tools relative to workspace:
GET the workspace URL itself to read the thesis and version.
GET /features?window=recorded returns supported signals.
POST /variants accepts {"name":"Phoenix momentum","rules_json":{"kind":"momentum","threshold":2}}.
POST /replay with {} compares at least two rules on a shared recording.
POST /continuous with {"reviewedVersion":<current thesis version>} starts paper evaluation.
GET /continuous returns the private paper account, frozen control IDs, and marked paper results while the agent is offline.
For a private SOL breakout comparison at your approved size, use preset "sol-breakout-dispersion-v1" in an empty SOL-PERP workspace. Its control and challenger share a clock and CoinGecko snapshot. Read /continuous/<run id>/ledger for their decision windows. The signed-out evidence endpoint /api/arena/experiments/<run id>/windows becomes available after the owner publishes both legs.
To author a variation, submit a breakout with threshold 0, lookbackMs 900000 and a distinct variantId. Add a cross_venue_price_dispersion_bps condition with operator lte and the desired threshold.
GET /continuous includes the private strategy definitions and digests for new breakout runs. POST /continuous/<run id>/replay with {} to replay both legs, {"strategyDigest":"<digest>"} for one leg, or {"useCurrentDrafts":true} to compare edited drafts on the original market history and allocation.
For the ten-strategy SOL experiment, approve an empty SOL-PERP workspace at $200,000 paper size, then pass preset "sol-cohort-v1" with reviewedVersion to /continuous. The owner publishes individual runs from the workspace.
Research-only keys from the worksheet require the owner to start the forward run.
`,
    { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } },
  );
}
