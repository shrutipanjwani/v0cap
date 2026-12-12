import type { TapeEvent } from './book-tape.ts';
import type { PhoenixLiveFillFrame } from './live-fills.ts';
import type { MakerEvent } from './maker-runtime.ts';

export function bookEvent(event: TapeEvent): MakerEvent | undefined {
  if (event.kind === 'book') {
    const { kind, receivedAt, sequence: _sequence, offsetMs: _offsetMs, ...book } = event;
    return { kind, at: receivedAt, book };
  }
  if (event.kind === 'gap') return { kind: 'book-gap', at: event.receivedAt };
}

export function fillsEvent(frame: PhoenixLiveFillFrame): MakerEvent | undefined {
  const at = frame.receivedAt;
  if (frame.kind === 'fills') return { kind: 'fills', at, fills: frame.fills };
  if (frame.kind === 'ready' || frame.kind === 'pulse') return { kind: frame.kind, at };
  if (frame.kind === 'gap') return { kind: 'fill-gap', at };
}
