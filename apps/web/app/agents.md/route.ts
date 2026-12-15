import { agentHosts } from '@market-reps/arena-contract';
import { agentIntro } from '../agent-intro';

const guide = agentIntro + `
## Connect a paper workspace

Use an HTTP client that can set headers and store secrets.
Resolve paths against the origin of this file and send credentials only to that origin.
Send JSON bodies with Content-Type: application/json.

1. Reuse a valid grant if the workspace, market and paper size match the request.
   Otherwise POST /api/agent-connections with {"name":"<agent name>","host":"<host>"}.
   Use a name of 1 to 48 characters and one of these host labels: ${agentHosts.join(', ')}.
   Omit experiment for a new idea or an existing workspace.
2. Store the returned id and token privately.
   Give the trader only the absolute approvalPath link, valid for ten minutes.
   They sign in and choose a workspace or select a market and paper size.
   Ordinary approval grants access for seven days and starts no simulation.
3. GET /api/agent-connections/{id}/status with Authorization: Bearer <token>.
   While pending, wait for the trader.
   Once approved, use the returned mcp or workspace path with the same authorization header.
   Stop on expired or revoked access.
4. Use MCP tools/list for the current tool schemas.
   For HTTP, append the paths below to workspace, preserving its full path.
   Read get_thesis (GET the workspace itself) and check id, market, notionalUsd, version and saved variants before making changes.

## Build the requested strategy

- Read get_phoenix_execution_skill for fill and funding assumptions.
  Use get_phoenix_features with the workspace symbol and window "recorded" (GET /features?window=recorded) for availableRules, metricCatalog, units and lookbacks.
  Check data coverage with inspect_phoenix_metrics (POST /metric-inspections).
  If a recording is unavailable, say so.
- Explain which rules implement the idea and which execution settings the simulator controls.
  If a signal, exit or risk constraint is unsupported, explain the gap and ask before substituting anything.
  Drafts can only use the supported rule schema.
- Use submit_variant (POST /variants) for each requested draft.
  Supply a distinct name, a short hypothesis and a rules_json object with kind, numeric threshold and a stable variantId.
  Use a lowercase letter followed by up to 39 lowercase letters, digits or hyphens for variantId.
  Optional conditions are combined with AND and each needs metric, operator (gte or lte) and threshold.
  Respect the metric's allowed lookbacks.
- For comparisons, keep the original first and vary only what the trader asked to change.
  Reusing a variantId edits that draft.
  Never replace a saved rule without permission.
  A workspace accepts up to five custom drafts in total.

## Replay or run on live prices

- For a paired replay of two to five drafts, call run_paired_replay (POST /replay with {}).
  To inspect a completed round, use its roundId consistently for features, metric inspection and replay.
  Keep the data used to tune rules separate from a fresh paper evaluation.
- Start a forward simulation only on the trader’s request.
  Check the latest drafts against the requested rules, then call start_paper_simulation (POST /continuous) with reviewedVersion set to that version and no preset.
  A research-only connection cannot start it.
  Check get_continuous_paper (GET /continuous) for the actual run and its status.
  If the rules changed or another run is active, verify what is running before reporting success.

## When the trader supplies a replay plan

Only use this path when the trader explicitly asks to launch a supported experiment supplied by v0cap.
Preserve the exact experiment JSON, including the original first, paper size, settings and any runtime digest.
Never infer a preset from a general request.

- Without a matching grant, include the experiment object alongside name and host in the initial connection request.
  Tell the trader that approving this plan starts the run.
  Check status for runId, runStatus and arenaPath before reporting success.
  Do not launch it again after approval.
- With a matching grant, POST /experiments under workspace with requestId and experiment.
  Use a fresh UUID per experiment and reuse it on retry.
  MCP clients can use the matching launch tool from tools/list with the same requestId and the plan fields its schema accepts.
- If a launch times out, check list_paper_experiments (GET /experiments) before retrying.
  Never silently change rejected settings or start a different strategy.

## Show the evidence

Send the absolute arenaPath for the confirmed run, or resolve /arena?workspace={workspaceId}&run={runId} using verified IDs.
Summarize the market, paper size, rules and current status.
For a selected skip, start with get_selected_evidence (GET /selected-evidence).
For comparisons, use get_experiment_ledger with runId (GET /continuous/{runId}/ledger) and page back to cover the requested period.
Link the returned terminalPath for the relevant decision when available.
Separate realized results from open exposure, account for fees and funding once, and flag missing observations.
If the evidence is inconclusive, say so.
`;

export function GET() {
  return new Response(guide, { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } });
}
