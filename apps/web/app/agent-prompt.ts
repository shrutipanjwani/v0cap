export function agentPrompt(origin: string, idea?: string, host?: string) {
  const connection = `Read ${origin}/agents.md. Connect my ${host ? host + ' ' : ''}agent to v0cap and send me the approval link.`;
  return connection + ' ' + (idea?.trim() || 'Help me test a strategy on Phoenix using paper capital.');
}
