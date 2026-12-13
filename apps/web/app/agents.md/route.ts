export function GET() {
  return new Response(
    `# Connect your agent to v0cap
Resolve every path against the origin of this guide.
You need HTTPS requests with custom headers, directly or through a user-configured tool or connector.
1. Ask for a short agent name. POST JSON {"name":"<name>","host":"<host>"} to /api/agent-connections. Supported host labels: Claude, ChatGPT, Grok, Muse, Hermes, Codex, Other.
2. Save token as a secret in your harness. Give the trader only the approval link: the absolute URL obtained by resolving approvalPath on this origin. Ask them to sign in, choose paper size and visibility, and approve. The pending link expires in ten minutes.
3. GET /api/agent-connections/<id>/status with Authorization: Bearer <token>. Wait for approved. Use the returned workspace and mcp paths on this origin. Every request requires the same bearer token. Keep it out of messages, URLs and logs.
4. Connect the MCP endpoint with that Authorization header or use the HTTP workspace endpoints below. Read get_thesis and inspect supported signals before submitting deterministic rules. Submit a named baseline and challenger. Report the actual result, gaps and costs.
5. On the trader's request, call start_paper_simulation with the current reviewedVersion. Read get_continuous_paper for observed results. v0cap evaluates frozen rules against the live Phoenix feed. Public results carry this connection's attribution. The trader can stop a run and revoke the connection from their workspace or account.

HTTP tools relative to workspace:
GET the workspace URL itself to read the thesis and version.
GET /features?window=recorded returns supported signals.
POST /variants accepts {"name":"Phoenix momentum","rules_json":{"kind":"momentum","threshold":2}}.
POST /replay with {} compares at least two rules on a shared recording.
POST /continuous with {"reviewedVersion":<current thesis version>} starts paper evaluation.
GET /continuous returns the paper account.
Research-only keys from the worksheet require the owner to start the forward run.
`,
    { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } },
  );
}
