import type { FastifyInstance } from 'fastify';
import type { ServerResponse } from 'node:http';
import type { ArenaSimulation } from '@market-reps/arena-contract';

export function registerPublicSimulationFeed(app: FastifyInstance, snapshot: () => ArenaSimulation[]) {
  const clients = new Map<ServerResponse, boolean>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let previous = '';
  let heartbeat = 0;

  function remove(client: ServerResponse) {
    clients.delete(client);
    if (clients.size === 0) {
      clearInterval(timer);
      timer = undefined;
      previous = '';
    }
  }

  function refresh() {
    try {
      const next = JSON.stringify(snapshot());
      const changed = previous !== next;
      const ping = Date.now() - heartbeat >= 10000;
      const packet = 'data: ' + next + '\n\n';
      previous = next;
      if (changed || ping) heartbeat = Date.now();
      for (const [client, initialized] of clients) {
        if (!changed && initialized && !ping) continue;
        if (client.writableLength > 2 * 1024 * 1024) {
          client.destroy();
          remove(client);
        } else {
          client.write(changed || !initialized ? packet : ': heartbeat\n\n');
          clients.set(client, true);
        }
      }
    } catch (error) {
      app.log.warn({ err: error }, 'Public simulation feed interrupted');
      for (const client of clients.keys()) client.destroy();
    }
  }

  app.get('/api/arena/live', (_request, reply) => {
    reply.hijack();
    const client = reply.raw;
    client.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });
    client.once('close', () => remove(client));
    clients.set(client, false);
    if (!timer) {
      timer = setInterval(refresh, 1500);
      refresh();
    }
  });
  app.addHook('preClose', async () => {
    for (const client of clients.keys()) client.end();
  });
}
