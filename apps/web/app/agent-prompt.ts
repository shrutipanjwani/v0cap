export function agentPrompt(origin: string, idea?: string, host?: string) {
  const client = host ? ` Use ${host} as the host.` : '';
  if (!idea?.trim()) {
    return `Read ${origin}/ai.txt and connect to my private paper workspace.${client} Reuse a matching connection or send me an approval link. Ask what I want to test before drafting any rules.`;
  }
  return `Read ${origin}/agents.md.${client} Reuse a matching paper connection or send me an approval link. ${idea.trim()}`;
}
