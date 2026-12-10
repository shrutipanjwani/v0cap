import { createInterface } from 'node:readline';
import { labSignals, summarizeLabExecution } from '@market-reps/arena-contract';
import type { LabReport, Thesis } from '@market-reps/arena-contract';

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
const protocols = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const tools = [
  { name: 'get_phoenix_features', description: 'Read the recorded SOL perpetual market evidence and supported rule families.',
    inputSchema: { type: 'object', properties: { symbol: { const: 'SOL-PERP' }, window: { const: 'recorded' } },
      required: ['symbol', 'window'], additionalProperties: false } },
  { name: 'submit_variant', description: 'Propose or revise one strategy rule family for the owner to review.',
    inputSchema: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 80 },
      rules_json: { type: 'object', properties: { kind: { enum: Object.keys(labSignals) }, threshold: { type: 'number' } },
        required: ['kind', 'threshold'], additionalProperties: false } }, required: ['name', 'rules_json'], additionalProperties: false } },
  { name: 'run_paired_replay', description: 'Run two to five current drafts on a single recorded Phoenix tape at the saved order size.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'get_thesis', description: 'Read the current proposals and paper trial status for the connected thesis.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'get_capital_readiness', description: 'Read the frozen cohort qualification checks and remaining funding prerequisites.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
];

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

function summarize(report: LabReport) {
  return { tapeId: report.tapeId, commitment: report.commitment, bookMaxAgeMs: report.bookMaxAgeMs,
    windows: report.windows.length, comparableWindows: report.comparableWindows,
    series: report.series.map(({ draft, netPnlUsd, feesUsd, drawdownUsd, closed, flat }) => ({ draft, netPnlUsd, feesUsd, drawdownUsd, closed, flat,
      execution: summarizeLabExecution(report, draft.kind) })) };
}

async function call(name: unknown, args: Record<string, unknown>) {
  switch (name) {
    case 'get_phoenix_features':
      if (args.symbol !== 'SOL-PERP' || args.window !== 'recorded') throw new Error('Use SOL-PERP with the recorded window.');
      return api('/features?symbol=SOL-PERP&window=recorded');
    case 'submit_variant': {
      const { id, version, variants } = await api<Thesis>('/variants', args);
      return { id, version, variants };
    }
    case 'run_paired_replay': {
      const { variants, report } = await api<NonNullable<Thesis['replay']>>('/replay', {});
      return { variants, ...summarize(report) };
    }
    case 'get_capital_readiness': return api('/readiness');
    case 'get_thesis': {
      const { id, title, version, notionalUsd, variants, trial, replay } = await api<Thesis>();
      return { id, title, version, notionalUsd, variants, capitalStatus: 'Paper evidence only',
        replay: replay && summarize(replay.report), trial: trial && { id: trial.id, status: trial.status, variants: trial.variants,
          lockedAt: trial.lockedAt, commitment: trial.commitment, execution: trial.execution,
          report: trial.report && summarize(trial.report), error: trial.error } };
    }
    default: throw new Error('Unknown tool.');
  }
}

type Message = { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: { protocolVersion?: string; name?: string; arguments?: Record<string, unknown> } };
const write = (id: Message['id'], payload: object) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...payload }) + '\n');

async function handle(line: string) {
  let message: Message;
  try { message = JSON.parse(line); }
  catch { write(null, { error: { code: -32700, message: 'Parse error' } }); return; }
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    write(message?.id ?? null, { error: { code: -32600, message: 'Invalid request' } });
    return;
  }
  if (message.id === undefined) return;
  const { id, method, params } = message;
  if (method === 'initialize') {
    const requested = params?.protocolVersion;
    write(id, { result: { protocolVersion: requested && protocols.includes(requested) ? requested : protocols[0],
      capabilities: { tools: {} }, serverInfo: { name: 'v0cap', version: '0.1.0' },
      instructions: 'Read the Phoenix features first. Propose alternatives and compare their paper results. The owner reviews and locks forward trials in v0cap.' } });
  } else if (method === 'ping') {
    write(id, { result: {} });
  } else if (method === 'tools/list') {
    write(id, { result: { tools } });
  } else if (method === 'tools/call') {
    try {
      const result = await call(params?.name, params?.arguments ?? {});
      write(id, { result: { content: [{ type: 'text', text: JSON.stringify(result) }] } });
    } catch (error) {
      write(id, { result: { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : 'v0cap request failed.' }] } });
    }
  } else {
    write(id, { error: { code: -32601, message: 'Method not found' } });
  }
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  await handle(line);
}
