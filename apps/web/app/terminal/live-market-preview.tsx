'use client';
import { Ladder, TradeTape, VenueContext, mid, price, useSamples, type Sample } from './market-widgets';
import { time } from './market-picker';

function VenueSummary({ sample }: { sample: Sample }) {
  const context = sample.context;
  if (context?.status !== 'available') return null;
  const prices = context.venues.flatMap(v => v.price && v.price > 0 ? [v.price] : []).sort((a, b) => a - b);
  const basis = context.venues.flatMap(v => v.basis == null ? [] : [v.basis]);
  const dispersion = prices.length === 8
    ? (prices[7] - prices[0]) / ((prices[3] + prices[4]) / 2) * 10000 : null;
  return (
    <div className="preview-metrics">
      <div>Phoenix mid<strong>${price.format(mid(sample))}</strong></div>
      <div title="Highest minus lowest venue price, relative to the median price">Price dispersion
        <strong>{dispersion == null ? '–' : dispersion.toFixed(2) + ' bps'}</strong>
      </div>
      <div title="Highest minus lowest reported basis in this snapshot">Basis range
        <strong>{basis.length < 3 ? '–' : ((Math.max(...basis) - Math.min(...basis)) * 100).toFixed(2) + ' bps'}</strong>
      </div>
    </div>
  );
}

export default function LiveMarketPreview({ market, venues }: { market: string; venues: boolean }) {
  const { samples, message } = useSamples(market, 1);
  const sample = samples[0];
  if (!sample) return <p className="preview-wait">{message}</p>;
  const base = market.replace(/-PERP$/, '');
  const q = sample.quote;
  return venues ? (
    <div className="preview-venues">
      <VenueSummary sample={sample} />
      <VenueContext sample={sample} />
    </div>
  ) : (
    <div className="preview-book">
      <div className="preview-metrics">
        <div>Best bid<strong data-tone="1">${price.format(q.bid)}</strong></div>
        <div>Best ask<strong data-tone="-1">${price.format(q.ask)}</strong></div>
        <div>Book · UTC<strong>{time(q.at)}</strong></div>
      </div>
      <div className="preview-tape">
        <Ladder quote={q} base={base} />
        <TradeTape sample={sample} base={base} />
      </div>
    </div>
  );
}
