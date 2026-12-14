export type EventPacket<Event> = { sequence: number; receivedAt: number; event: Event };

export type OrderedCursor = { sequence: number; receivedThrough: number };

export function createOrderedLoop<Event, Output>(startedAt: number, apply: (packet: EventPacket<Event>) => Output, saved?: OrderedCursor) {
  let cursor = saved?.sequence ?? 0;
  let receivedThrough = saved?.receivedThrough ?? startedAt;
  let failed = false;

  function ingest(packet: EventPacket<Event>) {
    if (failed || !packet || packet.sequence !== cursor + 1 || !Number.isSafeInteger(packet.receivedAt) ||
        packet.receivedAt < receivedThrough) {
      throw new Error('Event stream has a missing sequence or regressed receipt time.');
    }
    try {
      const output = apply(packet);
      cursor = packet.sequence;
      receivedThrough = packet.receivedAt;
      return output;
    } catch (error) {
      failed = true;
      throw error;
    }
  }

  function next(event: Event, receivedAt: number): EventPacket<Event> {
    return { sequence: cursor + 1, receivedAt: Math.max(receivedThrough, receivedAt), event };
  }

  return { ingest, next, cursor: (): OrderedCursor => ({ sequence: cursor, receivedThrough }) };
}
