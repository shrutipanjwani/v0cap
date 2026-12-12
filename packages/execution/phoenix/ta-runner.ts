export type IndicatorRule = { indicator: 'ema-cross'; fast: number; slow: number } |
  { indicator: 'rsi-cross'; period: number; enterAbove: number; exitAbove: number };
export type TaSpec = { kind: 'ta'; barMs: number; capBps: number; lots: number; rule: IndicatorRule };

export function validateTa(spec: TaSpec) {
  const period = (n: number) => Number.isSafeInteger(n) && n >= 2 && n <= 1000;
  const { rule } = spec;
  if (!Number.isSafeInteger(spec.barMs) || spec.barMs < 1000 || spec.barMs > 86_400_000 ||
      !Number.isSafeInteger(spec.capBps) || spec.capBps < 1 || spec.capBps > 1000 || !rule ||
      !(rule.indicator === 'ema-cross' && period(rule.fast) && period(rule.slow) && rule.fast < rule.slow ||
        rule.indicator === 'rsi-cross' && period(rule.period) && Number.isFinite(rule.enterAbove) &&
        Number.isFinite(rule.exitAbove) && rule.enterAbove >= 0 && rule.enterAbove < rule.exitAbove && rule.exitAbove <= 100))
    throw new Error('Invalid TA interval, price cap or indicator parameters.');
}

function average(period: number, alpha: number) {
  let count = 0, sum = 0, value: number | undefined;
  return (sample: number) => {
    if (value !== undefined) value += alpha * (sample - value);
    else {
      sum += sample;
      if (++count === period) value = sum / period;
    }
    return value;
  };
}

export function createTaSignal(spec: TaSpec) {
  const { rule } = spec;
  const fast = rule.indicator === 'ema-cross' ? average(rule.fast, 2 / (rule.fast + 1)) : undefined;
  const slow = rule.indicator === 'ema-cross' ? average(rule.slow, 2 / (rule.slow + 1)) : undefined;
  const gain = rule.indicator === 'rsi-cross' ? average(rule.period, 1 / rule.period) : undefined;
  const loss = rule.indicator === 'rsi-cross' ? average(rule.period, 1 / rule.period) : undefined;
  let lastPrice: number | undefined, previous: number | undefined;
  return (price: number) => {
    const prior = previous;
    let value: number | undefined, fastEma: number | undefined, slowEma: number | undefined;
    if (rule.indicator === 'ema-cross') {
      fastEma = fast!(price);
      slowEma = slow!(price);
      if (fastEma !== undefined && slowEma !== undefined) value = fastEma - slowEma;
    } else if (lastPrice !== undefined) {
      const change = price - lastPrice;
      const up = gain!(Math.max(0, change)), down = loss!(Math.max(0, -change));
      if (up !== undefined && down !== undefined) value = down === 0 ? (up === 0 ? 50 : 100) : 100 - 100 / (1 + up / down);
    }
    lastPrice = price;
    previous = value;
    const enter = rule.indicator === 'ema-cross' ? 0 : rule.enterAbove;
    const exit = rule.indicator === 'ema-cross' ? 0 : rule.exitAbove;
    const ready = value !== undefined && prior !== undefined;
    let action: 'buy' | 'sell' | null = null;
    if (prior !== undefined && value !== undefined) {
      if (prior <= enter && value > enter) action = 'buy';
      else if (rule.indicator === 'ema-cross' ? prior >= exit && value < exit : prior <= exit && value > exit) action = 'sell';
    }
    return { price, fastEma, slowEma, previous: prior, value, ready, enter, exit, action };
  };
}
