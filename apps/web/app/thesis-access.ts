import type { ArenaMarket } from '@market-reps/arena-contract';

export const connectionKey = (market: ArenaMarket) => market === 'SOL-PERP' ? 'v0cap.thesis.v1'
  : market === 'BTC-PERP' ? 'v0cap.thesis.btc.v1' : 'v0cap.thesis.' + market + '.v1';
