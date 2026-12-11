export type OrderSide = 'buy' | 'sell';

export type OrderIntent = Readonly<{
  side: OrderSide;
  policy: 'ioc' | 'post-only';
  limitPriceQuoteLotsPerSol: bigint;
  baseLots: bigint;
}>;

export type MarketStrategy<Market, State, Decision> = {
  decide(market: Market, state: State): Decision;
};
