export function GET(request: Request) {
  const origin = new URL(request.url).origin;
  return new Response(
    `# v0cap paper strategy research
Ask the trader what they want to test, on which Phoenix perpetual and at what paper size.
Open ${origin}/workspace?start=agent to save that thesis. The owner chooses visibility and connects your MCP client with the one-hour thesis key.
Use get_thesis and get_phoenix_features for the saved market. Inspect metric coverage with inspect_phoenix_metrics.
Translate the idea into supported deterministic rules. Explain unsupported signals before proposing an alternative.
Use submit_variant for a baseline and up to four challengers. Run run_paired_replay once on their shared tape.
Link the trader back to the workspace. Explain fills, costs, open exposure and missing data. The owner reviews and locks the forward trial.
Keep credentials in the MCP configuration. The research connection grants no wallet signing authority.
`,
    { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } },
  );
}
