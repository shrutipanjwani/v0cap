import { createInterface } from 'node:readline';
import { handleThesisMcp } from './thesis-mcp-protocol.ts';

const { V0CAP_THESIS_ID: thesisId, V0CAP_AGENT_TOKEN: token, V0CAP_ORIGIN: origin = 'http://127.0.0.1:4173' } = process.env;
if (!thesisId || !/^[a-f0-9-]{36}$/.test(thesisId) || !token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
  process.stderr.write('Connect this agent from a saved v0cap thesis first.\n');
  process.exit(1);
}
const base = new URL('/api/theses/' + thesisId, origin);
if (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))) {
  process.stderr.write('A v0cap connection requires HTTPS or a loopback server.\n');
  process.exit(1);
}
async function api<T>(path = '', body?: unknown): Promise<T> {
  const response = await fetch(base.toString() + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  const json = await response.json();
  if (!response.ok) throw new Error(response.status === 401 ? 'The agent key expired or was replaced. Reconnect from v0cap.' : json.error || 'v0cap rejected the request.');
  return json as T;
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let message: unknown;
  try { message = JSON.parse(line); }
  catch {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
    continue;
  }
  const result = await handleThesisMcp(message, api);
  if (result) process.stdout.write(JSON.stringify(result) + '\n');
}
