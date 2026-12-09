import type { Decision, Observation, Setup, Verdict } from '@market-reps/arena-contract';

export function compare(observation: Observation, setup: Setup): Decision {
  const { book, spot, capturedAt } = observation;
  const [previous, latest] = spot.bars.slice(-2);
  const spotFresh = latest.time - previous.time === 60_000 && capturedAt - (latest.time + 60_000) <= 90_000;
  const spotBps = (latest.close / previous.close - 1) * 10_000;
  const limitPrice = book.mid * (1 + setup.capBps / 10_000);
  const requested = setup.notional / book.mid;
  let remaining = requested;
  let cost = 0;
  let levelCount = 0;

  for (const [price, available] of book.asks) {
    if (price > limitPrice || remaining <= 0) break;
    const used = Math.min(available, remaining);
    remaining -= used;
    cost += used * price;
    levelCount++;
  }

  const quantity = requested - remaining;
  const baseline: Verdict = remaining <= 1e-8 ? 'eligible' : 'depth';
  const challenger: Verdict = !spotFresh ? 'stale' : spotBps < setup.confirmationBps ? 'spot' : baseline;
  return { baseline, challenger, limitPrice, requested, quantity, levelCount, spotBps, averagePrice: quantity ? cost / quantity : null };
}
