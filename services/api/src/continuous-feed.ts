import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { capturePhoenixTape, crossVenueCoin } from '@market-reps/execution/phoenix/tape';
import { readPublishedFunding } from '@market-reps/execution/phoenix';
import { capturePerpContext } from './perp-context.ts';
import { capturePhoenixBasis } from './phoenix-basis.ts';
import type { MarketFeed } from './continuous-paper.ts';

const pollSeconds=Number(process.env.V0CAP_PERP_CONTEXT_POLL_SECONDS ?? 900);
if(!Number.isSafeInteger(pollSeconds) || pollSeconds<30 || pollSeconds>3600)
  throw Error('V0CAP_PERP_CONTEXT_POLL_SECONDS must be between 30 and 3600.');
export const perpContextIntervalMs=pollSeconds*1000;

export function phoenixContinuousFeed(reserveCredit: () => boolean): MarketFeed {
  const contextDue = new Map<string, number>();
  return async (market, rules, external, publish, needsContext, nextFunding, lastContextAt) => {
    const segmentMs = 300_000;
    const folder = await mkdtemp(join(tmpdir(), 'v0cap-phoenix-segment-'));
    const controller = new AbortController();
    const signal = AbortSignal.any([external, controller.signal]);
    let writeError: unknown;
    const timer = setInterval(() => {
      try {
        if (!signal.aborted) publish({ kind: 'timer' }, Date.now());
      } catch (error) {
        writeError = error;
        controller.abort();
      }
    }, 500);
    const basis = capturePhoenixBasis(join(folder, 'basis'), segmentMs, signal, rules.symbol, (frame) => {
      if (!signal.aborted) publish({ kind: 'perp-basis', frame }, frame.receivedAt);
    });
    async function auxiliary() {
      while (!signal.aborted) {
        const now = Date.now(),
          from = nextFunding();
        if (from <= now) {
          try {
            for (const point of await readPublishedFunding(
              rules,
              from - 1,
              Math.min(now, from + 7 * 3600_000),
              signal,
            )) {
              if (!signal.aborted && point.at >= from)
                publish(
                  {
                    kind: 'funding',
                    effectiveAt: point.at,
                    hourlyRatePercent: point.hourlyRatePercent,
                    rateQuoteLotsPerBaseLot: String(point.fundingQuoteLotsPerBaseLot),
                  },
                  Date.now(),
                );
            }
          } catch {
            if (!signal.aborted)
              publish({ kind: 'funding-gap', reason: 'Awaiting verified Phoenix settlement.' }, Date.now());
          }
        }
        if (needsContext() && now >= Math.max(contextDue.get(market) ?? 0, (lastContextAt?.() ?? 0) + perpContextIntervalMs) && !signal.aborted) {
          const key = process.env.COINGECKO_ANALYST_API_KEY || process.env.COINGECKO_PRO_API_KEY;
          const coin =
            crossVenueCoin(rules) ?? (market === 'SOL-PERP' ? 'solana' : market === 'BTC-PERP' ? 'bitcoin' : null);
          contextDue.set(market, now + perpContextIntervalMs);
          const context = await capturePerpContext(
            signal,
            key && coin && reserveCredit() ? key : undefined,
            market,
            coin,
          );
          if (!signal.aborted) publish({ kind: 'cross-venue-context', market, context }, context.receivedAt);
        }
        await delay(30_000, undefined, { signal }).catch((error) => {
          if (!signal.aborted) throw error;
        });
      }
    }
    const auxiliaries = Promise.all([basis, auxiliary()]).catch((error) => {
      controller.abort();
      return { error };
    });
    try {
      await capturePhoenixTape(
        join(folder, 'book'),
        segmentMs,
        signal,
        true,
        join(folder, 'flow'),
        {
          book(frame) {
            if (signal.aborted) return;
            if (frame.kind === 'book') {
              const { kind, receivedAt, offsetMs, sequence, ...book } = frame;
              publish({ kind, book }, receivedAt);
            } else if (frame.kind === 'gap') publish({ kind: 'book-gap' }, frame.receivedAt);
          },
          fills(frame) {
            if (!signal.aborted) publish({ kind: 'perp-flow', frame }, frame.receivedAt);
          },
        },
        rules.symbol,
      );
    } finally {
      clearInterval(timer);
      controller.abort();
      const result = await auxiliaries;
      await rm(folder, { recursive: true, force: true });
      if (writeError) throw writeError;
      if ('error' in result) throw result.error;
    }
  };
}
