# Phoenix market stream v1

The public read-only endpoint is `GET /api/terminal/markets/:market/stream` using server-sent events.
The TypeScript contract is in [terminal-stream.ts](../../packages/arena-contract/terminal-stream.ts).
The API uses the active paper worker's accepted book when available.
For an idle market it shares a viewer subscription until the last reader disconnects.
Opening Markets never creates an account, paper run or trade.

## Reading from any language

- Decode each default SSE message as JSON with protocol `v0cap.terminal.v1`.
- Order by `sequence` within a single `market` and `stream`.
  The first sequence can be greater than one.
  Use the SSE id `stream:sequence` as the reconnect header `Last-Event-ID`.
- A `book` carries a full snapshot of up to eight bid and ask levels, best first, in pairs of USD price and base quantity.
  The graph hash identifies the public example definition.
  Read node values by ID and preserve null as unknown.
  A passing signal alone does not imply an order or fill.
- `at` is the local receipt timestamp in Unix milliseconds.
  The quote preserves Phoenix slot, slot index and exchange timestamp when provided.
  HTTP supplements have no exchange timestamp or slot index.
  A non-null `packet` is the durable paper worker cursor, which can skip intervening events.
  Private strategy decisions require the authorized run inspector.
- On a `gap`, discard the current book and wait for the next full snapshot.
  Do the same on an SSE `reset`, a changed stream or a skipped sequence.
  Never interpolate across these boundaries.
  A channel retains up to 256 frames in memory and is released when its last client disconnects.
  History beyond that window requires a separate recording.

## Go parity check

Start the [local API](../../README.md#3-start-the-app) and install Go 1.22 or later.
From the repository root, check a short capture of the public SOL-PERP book.

```sh
go build -C services/marketdata -o /tmp/v0cap-checkstream ./cmd/checkstream
curl -NsS http://127.0.0.1:8080/api/terminal/markets/SOL-PERP/stream | /tmp/v0cap-checkstream -books 20
```

The command exits after 20 books, so curl can report a closed downstream pipe.
For a saved SSE stream, pass the file on stdin without the count flag.
This checker verifies envelope continuity, depth order, top prices, the five-level bid share and the spread relative to best bid.
It has no credentials and cannot submit intents.
TypeScript remains authoritative for strategy execution.
