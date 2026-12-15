export function agentPrompt(origin: string, idea?: string, host?: string) {
  const connection = `Read ${origin}/agents.md. Use my ${host ? host + ' ' : ''}agent’s existing paper grant if it matches. Otherwise send one approval link with the experiment filled in.`;
  return connection + ' ' + (idea?.trim() || 'Help me test a strategy on Phoenix using paper capital.');
}
