import { agentIntro } from '../agent-intro';

const guide = agentIntro + `
## Next steps

Read /agents.md on this same origin for connection, strategy and replay instructions.
Reuse a matching grant or send the trader a browser approval link when they need one.
Check which signals and rules the workspace supports before promising a result.
Explain any limitations and ask before changing the idea.

Run only what the trader requests.
After a confirmed paper launch, send the private Arena link and a short summary of what’s running.
When they ask why a trade happened or was skipped, show the recorded decision and link to it.
`;

export function GET() {
  return new Response(guide, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
