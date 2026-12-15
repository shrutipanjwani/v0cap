import results from './btc-replay-results.json';

export const btcReplayPresets = [
  { preset: 'twap', name: 'TWAP execution', family: 'Execution scheduling', description: 'Buy in five timed slices and compare the cost with an immediate order.' },
  { preset: 'grid', name: 'Price grid', family: 'Market making', description: 'Quote both sides two ticks apart. Replace filled rungs one level back. The recorded example caps inventory at 0.003 BTC.' },
  { preset: 'ema', name: 'EMA crossover', family: 'Trend following', description: 'Enter when the 3-bar EMA crosses above the 7-bar EMA on one-second bars. Exit on the reverse cross.' },
  { preset: 'rsi', name: 'RSI recovery', family: 'Mean reversion', description: 'Enter when 5-bar RSI crosses above 30 on one-second bars. Exit when it crosses above 70.' },
] as const;

export type BtcReplayPreset = (typeof btcReplayPresets)[number];
export const btcReplayId = (strategy: BtcReplayPreset) => 'btc-' + strategy.preset;
const money = new Intl.NumberFormat('en-US', {style:'currency', currency:'USD', maximumFractionDigits:6});
export const replayMoney = (value: number | null) => value === null ? 'Unscored' : money.format(value);

export function btcReplaySummary({preset}: BtcReplayPreset) {
  if (preset === 'twap') return {
    value: replayMoney(results.twap.shortfallUsd), metric: 'Execution shortfall', activity: results.twap.slices + ' slices',
  };
  const {fills, markedPnlBeforeFundingUsd} = results[preset];
  return {
    value: fills ? replayMoney(markedPnlBeforeFundingUsd) : 'No fills',
    metric: 'Marked P&L before funding', activity: fills + (fills === 1 ? ' fill' : ' fills'),
  };
}
