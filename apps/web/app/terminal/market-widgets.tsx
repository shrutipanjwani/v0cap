'use client';
import { useEffect, useState } from 'react';
import { time, usd } from './market-picker';
import { terminalProtocol, type TerminalFrame, type TerminalSnapshot } from '@market-reps/arena-contract';
import type { PhoenixSignalGraph } from '@market-reps/execution/phoenix';

type Frame = TerminalFrame<PhoenixSignalGraph>;
type Book = Extract<Frame, { kind: 'book' }>;
export type Sample = TerminalSnapshot &
  Pick<Book, 'signal' | 'quote'> &
  Partial<Pick<Book, 'packet' | 'sequence'>>;
export const mid = ({ quote: q }: Sample) => (q.bid + q.ask) / 2;
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 9 });
export const price = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 9 });

export function useSamples(market: string, capacity = 256) {
  const [samples, set] = useState<Sample[]>([]),
    [message, say] = useState('Connecting to Phoenix…');
  useEffect(() => {
    const path = '/api/terminal/markets/' + encodeURIComponent(market);
    let source: EventSource,
      retry: number,
      paint = 0,
      cursor: Frame | undefined;
    let last = performance.now(),
      buffer: Sample[] = [];
    function clear(reason: string) {
      buffer = [];
      cancelAnimationFrame(paint);
      paint = 0;
      set([]);
      say(reason);
    }
    function connect() {
      source = new EventSource(path + '/stream');
      source.addEventListener('reset', () => {
        cursor = undefined;
        clear('Resyncing book…');
      });
      source.onmessage = (event) => {
        let frame: Frame;
        try {
          frame = JSON.parse(event.data);
        } catch {
          clear('Invalid frame');
          return;
        }
        if (frame.protocol !== terminalProtocol || frame.market !== market) {
          clear('Incompatible feed');
          return;
        }
        if (cursor && cursor.stream === frame.stream && frame.sequence <= cursor.sequence) return;
        if (cursor && (cursor.stream !== frame.stream || cursor.sequence + 1 !== frame.sequence)) buffer = [];
        cursor = frame;
        if (frame.kind === 'gap') {
          clear('Feed interrupted · ' + frame.reason.replaceAll('-', ' '));
          return;
        }
        last = performance.now();
        buffer.push(frame);
        if (buffer.length > capacity) buffer.shift();
        if (!paint)
          paint = requestAnimationFrame(() => {
            paint = 0;
            set(buffer.slice());
            say('');
          });
      };
      source.onerror = () => {
        clear('Reconnecting to Phoenix…');
        if (source.readyState === EventSource.CLOSED) retry = window.setTimeout(connect, 3000);
      };
    }
    connect();
    const check = window.setInterval(() => {
      if (performance.now() - last > 6000) clear('Waiting for fresh Phoenix depth…');
    }, 1000);
    return () => {
      clearInterval(check);
      clearTimeout(retry);
      cancelAnimationFrame(paint);
      source.close();
    };
  }, [market, capacity]);
  return { samples, message };
}

export function TradeTape({ sample, base }: { sample: Sample; base: string }) {
  return (
    <section className="mk-trades">
      <header>
        <strong>Recent trades</strong>
        <span>
          {sample.tradeFeed === 'connected'
            ? 'Phoenix'
            : sample.tradeFeed === 'interrupted'
              ? 'Interrupted'
              : 'Connecting'}
        </span>
      </header>
      <div className="mk-trade">
        <span>Time · UTC</span>
        <span title="Executed quote amount divided by base size">Fill price</span>
        <span>Size · {base}</span>
      </div>
      {sample.trades?.length ? (
        sample.trades.slice(0, 8).map((trade, i) => (
          <div className="mk-trade" key={i}>
            <span>{time(trade.at)}</span>
            <span aria-label={trade.side + ' ' + trade.price} data-tone={trade.side === 'buy' ? 1 : -1}>
              {price.format(Number(trade.price.toPrecision(8)))}
            </span>
            <span>{number.format(trade.size)}</span>
          </div>
        ))
      ) : (
        <p>Waiting for a Phoenix trade</p>
      )}
    </section>
  );
}
export function VenueContext({ sample }: { sample: Sample }) {
  const c = sample.context;
  return (
    <section className="mk-context">
      <header>
        <strong>
          <img src="/coingecko-mark.svg" alt="" width="16" height="16" />
          CoinGecko
        </strong>
        {c && <span>Snapshot · {time(c.receivedAt)} UTC</span>}
      </header>
      {c?.status === 'available' ? (
        <div className="mk-venues">
          <table>
            <thead>
              <tr>
                <th>Perpetuals</th>
                <th>Price</th>
                <th title="Venue price versus Phoenix midpoint">vs Phoenix</th>
                <th>Funding</th>
                <th>Open interest</th>
                <th>Trade · UTC</th>
              </tr>
            </thead>
            <tbody>
              {c.venues.map((v, i) => (
                <tr key={i}>
                  <td>{v.exchange.replace(' (Futures)', '')}</td>
                  <td>{v.price != null ? price.format(v.price) : '–'}</td>
                  <td>{v.price != null ? ((v.price / mid(sample) - 1) * 10000).toFixed(1) + ' bps' : '–'}</td>
                  <td>{v.fundingRate != null ? v.fundingRate.toFixed(4) + '%' : '–'}</td>
                  <td>{usd(v.openInterestUsd)}</td>
                  <td>{time(v.lastTradeAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>No CoinGecko snapshot for this book.</p>
      )}
    </section>
  );
}
export function Ladder({ quote: q, base }: { quote: Book['quote']; base: string }) {
  const max = Math.max(...q.bids.concat(q.asks).map(([, size]) => size));
  return (
    <section className="md-depth">
      <div className="md-bar">
        <strong>Order book</strong>
        <span>Spread</span>
        <b>{number.format(q.ask - q.bid)} USD</b>
      </div>
      <div className="md-level">
        <span>Size · {base}</span>
        <span>Bid</span>
        <span>Ask</span>
        <span>Size · {base}</span>
      </div>
      {Array.from({ length: 8 }, (_, i) => {
        const bid = q.bids[i],
          ask = q.asks[i];
        return (
          <div key={i} className="md-level">
            <i style={{ width: (50 * (bid?.[1] ?? 0)) / max + '%' }} />
            <i style={{ width: (50 * (ask?.[1] ?? 0)) / max + '%' }} />
            <span>{bid ? number.format(bid[1]) : ''}</span>
            <b>{bid ? price.format(bid[0]) : ''}</b>
            <b>{ask ? price.format(ask[0]) : ''}</b>
            <span>{ask ? number.format(ask[1]) : ''}</span>
          </div>
        );
      })}
    </section>
  );
}
