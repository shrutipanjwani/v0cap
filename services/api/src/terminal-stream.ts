import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import type { FastifyInstance } from 'fastify';
import {
  isArenaMarket,
  marketBase,
  terminalProtocol,
  type ArenaMarket,
  type TerminalFrame,
  type TerminalSnapshot,
  type TerminalTrade,
} from '@market-reps/arena-contract';
import {
  buildPhoenixStrategyGraph,
  compilePhoenixSignalGraph,
  type PhoenixSignalGraph,
  normalizePhoenixFill,
  type PhoenixPrint,
} from '@market-reps/execution/phoenix';
import type { TerminalData } from './terminal-data.ts';
import {
  liveFillObserver,
  type PhoenixLiveFillFrame,
  cursorRegressed,
  receiveBooks,
  readPhoenixPublic,
  type BookSnapshot,
} from '@market-reps/execution/phoenix/tape';
import { readPhoenixBook } from './phoenix-book.ts';

type Frame = TerminalFrame<PhoenixSignalGraph>;
type Gap = Extract<Frame, { kind: 'gap' }>['reason'];
type Wire = { id: string; text: string };
const maxAgeMs = 5000;
const historyLimit = 256;
const graph = buildPhoenixStrategyGraph(
  [60, 55, 65].map((threshold) => ({
    kind: 'imbalance',
    threshold,
    variantId: 'bid-share-' + threshold,
  })),
)!;
const evaluator = compilePhoenixSignalGraph(graph);

// Public overlays are evaluated over the accepted book. No strategy, account,
// wallet or private graph is read from the paper run.
export function terminalBook(book: BookSnapshot, at: number) {
  const quote = {
    at,
    slot: book.slot,
    slotIndex: book.slotIndex,
    exchangeAt: book.timestamp,
    transport: book.transport ?? ('ws' as const),
    bid: book.bids[0][0],
    ask: book.asks[0][0],
    bids: book.bids.slice(0, 8),
    asks: book.asks.slice(0, 8),
  };
  return {
    quote,
    signal: { graph, hash: evaluator.hash, values: evaluator.evaluate(book, () => undefined).values },
  };
}

function write(client: ServerResponse, text: string) {
  if (client.destroyed || client.writableEnded) return;
  // Slow readers reconnect with their last delivered ID. Never queue
  // unbounded writes on the paper worker.
  if (client.writableLength > 1024 * 1024) {
    client.destroy();
    return;
  }
  client.write(text);
}

class MarketChannel {
  readonly stream = randomUUID();
  readonly clients = new Set<ServerResponse>();
  private history: Wire[] = [];
  private sequence = 0;
  private previous?: BookSnapshot;
  private lastAt = 0;
  private viewer?: AbortController;
  private pending: Wire[] = [];
  private flush?: NodeJS.Immediate;
  private readonly market: ArenaMarket;
  private data?: TerminalData;
  private prints: { trade: TerminalTrade; key: string; receivedAt: number }[] = [];
  private feed: TerminalSnapshot['tradeFeed'] = 'waiting';
  private readonly stop = new AbortController();
  constructor(market: ArenaMarket, data?: TerminalData) {
    this.data = data;
    this.market = market;
    if (data) void this.seed();
  }
  private async seed() {
    const symbol = marketBase(this.market);
    try {
      const { response: result } = await readPhoenixPublic(
        'https://perp-api.phoenix.trade/v1/trades/' + encodeURIComponent(symbol) + '/fills?limit=15',
        4500,
        10000,
      );
      if (!result.ok || this.stop.signal.aborted) {
        await result.body?.cancel();
        return;
      }
      const { data } = (await result.json()) as { data: Record<string, unknown>[] };
      if (Array.isArray(data))
        this.addTrades(
          data.map((row) => normalizePhoenixFill(row, symbol)),
          Date.now(),
        );
    } catch {
      /* New fills can still arrive over the live subscription. */
    }
  }
  private addTrades(fills: PhoenixPrint[], receivedAt: number) {
    const seen = new Map<string, number>();
    const prior = new Set(this.prints.map((t) => t.key));
    for (const fill of fills) {
      const id = [fill.signature, fill.eventAt, fill.takerBase, fill.takerQuote].join(':');
      const occurrence = (seen.get(id) ?? 0) + 1;
      seen.set(id, occurrence);
      const key = id + ':' + occurrence;
      if (prior.has(key)) continue;
      this.prints.push({
        key,
        receivedAt,
        trade: {
          at: fill.eventAt,
          side: fill.takerBase > 0 ? 'buy' : 'sell',
          price: Math.abs(fill.takerQuote / fill.takerBase),
          size: Math.abs(fill.takerBase),
        },
      });
    }
    this.prints.sort((a, b) => b.trade.at - a.trade.at);
    this.prints.length = Math.min(15, this.prints.length);
  }
  flow(frame: PhoenixLiveFillFrame) {
    if (frame.kind === 'gap' || frame.kind === 'end') {
      this.feed = 'interrupted';
      return;
    }
    this.feed = 'connected';
    if (frame.kind === 'fills') this.addTrades(frame.fills, frame.receivedAt);
  }

  private emit(
    event: Pick<Frame, 'at' | 'packet'> &
      (
        { kind: 'gap'; reason: Gap } | ({ kind: 'book' } & TerminalSnapshot & ReturnType<typeof terminalBook>)
      ),
  ) {
    const frame: Frame = {
      protocol: terminalProtocol,
      market: this.market,
      stream: this.stream,
      sequence: ++this.sequence,
      ...event,
    };
    const id = this.stream + ':' + this.sequence;
    const wire = { id, text: 'id: ' + id + '\ndata: ' + JSON.stringify(frame) + '\n\n' };
    this.history.push(wire);
    if (this.history.length > historyLimit) this.history.shift();
    this.pending.push(wire);
    if (this.pending.length >= 128) this.drain();
    else if (!this.flush) this.flush = setImmediate(() => this.drain());
  }
  private drain() {
    clearImmediate(this.flush);
    this.flush = undefined;
    if (!this.pending.length) return;
    const text = this.pending.map((w) => w.text).join('');
    this.pending = [];
    for (const client of this.clients) write(client, text);
  }
  join(client: ServerResponse, lastId?: string) {
    this.drain();
    this.check();
    this.drain();
    this.clients.add(client);
    const index = lastId ? this.history.findIndex((w) => w.id === lastId) : -1;
    if (lastId && index < 0) write(client, 'event: reset\ndata: cursor expired\n\n');
    const replay = index < 0 ? this.history.slice(-1) : this.history.slice(index + 1);
    for (const wire of replay) write(client, wire.text);
  }
  gap(reason: Gap, at = Date.now(), packet: number | null = null) {
    this.previous = undefined;
    this.lastAt = 0;
    this.emit({ kind: 'gap', reason, at, packet });
  }
  check() {
    if (this.lastAt && Date.now() - this.lastAt > maxAgeMs) this.gap('stale');
  }
  accept(book: BookSnapshot, at: number, packet: number | null) {
    if (!book.bids.length || !book.asks.length || book.bids[0][0] >= book.asks[0][0]) {
      this.gap('invalid-book', at, packet);
      return;
    }
    if (this.previous && (cursorRegressed(book, this.previous) || at < this.lastAt)) {
      // Late HTTP supplements can never supersede a newer WebSocket book.
      if (book.transport !== 'http' && this.previous.transport !== 'http')
        this.gap('cursor-regressed', at, packet);
      return;
    }
    if (this.previous?.slot === book.slot && this.previous.slotIndex === book.slotIndex) return;
    if (this.lastAt && at - this.lastAt > maxAgeMs) this.gap('stale', at);
    this.previous = book;
    this.lastAt = at;
    this.emit({
      kind: 'book',
      at,
      packet,
      ...terminalBook(book, at),
      ...this.data?.snapshot(this.market, at),
      tradeFeed: this.feed,
      trades: this.prints.filter((p) => p.receivedAt <= at && p.trade.at <= at).map((p) => p.trade),
    });
  }
  stopViewer() {
    this.viewer?.abort();
    this.viewer = undefined;
  }
  // Only used if the paper worker has no subscription to this market.
  startViewer() {
    if (this.viewer) return;
    const controller = (this.viewer = new AbortController());
    const { signal } = controller,
      symbol = marketBase(this.market);
    const accept = (book: BookSnapshot, at: number) => {
      if (!signal.aborted) this.accept(book, at, null);
      return undefined;
    };
    const snapshots = async () => {
      while (!signal.aborted) {
        if (Date.now() - this.lastAt > 1000) {
          try {
            const { book, receivedAt } = await readPhoenixBook(symbol);
            accept(book, receivedAt);
          } catch {
            /* The stale timer invalidates the last mark. */
          }
        }
        await delay(1000, undefined, { signal });
      }
    };
    const socket = async () => {
      while (!signal.aborted) {
        const fills = liveFillObserver(symbol, (frame) => {
          if (!signal.aborted) this.flow(frame);
        });
        const reason = await receiveBooks(symbol, signal, accept, fills).catch(() => 'socket-error');
        if (signal.aborted) return;
        if (!this.previous?.transport) this.gap('feed-gap');
        await delay(reason === 'subscription-rejected' ? 10000 : 1500, undefined, { signal });
      }
    };
    void Promise.all([socket(), snapshots()]).catch(() => {
      if (!signal.aborted) for (const client of this.clients) client.end();
    });
  }
  close() {
    this.stop.abort();
    this.stopViewer();
    clearImmediate(this.flush);
    for (const client of this.clients) client.end();
  }
}

export function registerTerminalStream(
  app: FastifyInstance,
  listed: (market: ArenaMarket) => Promise<boolean>,
  data?: TerminalData,
) {
  const channels = new Map<ArenaMarket, MarketChannel>();
  const workers = new Set<ArenaMarket>();
  let clients = 0,
    closing = false,
    ticks = 0;
  const clock = setInterval(() => {
    ticks++;
    if (channels.size && ticks % 5 === 0) void data?.refresh([...channels.keys()]);
    for (const channel of channels.values()) {
      channel.check();
      if (ticks % 10 === 0) for (const client of channel.clients) write(client, ': heartbeat\n\n');
    }
  }, 1000);
  clock.unref();
  app.get<{ Params: { market: string } }>('/api/terminal/markets/:market/stream', async (request, reply) => {
    const market = request.params.market;
    if (!isArenaMarket(market)) return reply.code(400).send({ error: 'Invalid Phoenix market.' });
    if (!workers.has(market) && !channels.has(market) && !(await listed(market).catch(() => false)))
      return reply.code(503).send({ error: 'Market unavailable.' });
    if (closing || clients >= 512 || (!channels.has(market) && channels.size >= 32))
      return reply.code(503).send({ error: 'Stream capacity reached.' });
    if (reply.raw.destroyed) return;
    const channel = channels.get(market) ?? new MarketChannel(market, data);
    channels.set(market, channel);
    void data?.refresh([...channels.keys()]);
    reply.hijack();
    const client = reply.raw;
    client.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });
    client.write('retry: 1500\n\n');
    clients++;
    client.once('close', () => {
      clients--;
      channel.clients.delete(client);
      if (!channel.clients.size) {
        channel.close();
        channels.delete(market);
      }
    });
    const last = request.headers['last-event-id'];
    channel.join(client, typeof last === 'string' ? last : undefined);
    if (!workers.has(market)) channel.startViewer();
  });
  app.addHook('preClose', async () => {
    closing = true;
    clearInterval(clock);
    for (const channel of channels.values()) channel.close();
    channels.clear();
  });
  return {
    flow(market: ArenaMarket, frame: PhoenixLiveFillFrame) {
      channels.get(market)?.flow(frame);
    },
    worker(market: ArenaMarket, active: boolean) {
      if (active) workers.add(market);
      else workers.delete(market);
      const channel = channels.get(market);
      if (!channel) return;
      channel.stopViewer();
      channel.flow({ kind: 'gap', receivedAt: Date.now() });
      channel.gap('source-change');
      if (!active && !closing) channel.startViewer();
    },
    observe(market: ArenaMarket, book: BookSnapshot | null, at: number, packet: number) {
      const channel = channels.get(market);
      if (!channel) return;
      if (book) channel.accept(book, at, packet);
      else channel.gap('feed-gap', at, packet);
    },
  };
}
export type TerminalObserver = ReturnType<typeof registerTerminalStream>;
