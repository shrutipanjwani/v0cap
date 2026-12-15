'use client';

import { useEffect, useRef, useState } from 'react';
import type { TerminalQuote } from '@market-reps/arena-contract';
import { requestArena } from './arena-api';
import { clock } from './arena-equity';

const price = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 5 });
const size = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });

type BookProps = { asset: 'SOL'; recorded?: TerminalQuote } | { asset: 'BTC'; recorded?: never };

export default function PhoenixBook({ asset, recorded }: BookProps) {
  const panel = useRef<HTMLDivElement>(null);
  const [quote, setQuote] = useState<TerminalQuote>();
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    let visible = false;
    let controller: AbortController | undefined;
    let refresh: ReturnType<typeof setTimeout>;
    let expiry: ReturnType<typeof setTimeout>;
    let lastSlot = 0;
    async function sample() {
      const request = new AbortController();
      controller = request;
      try {
        const q = await requestArena<TerminalQuote>('/api/terminal/markets/' + asset + '-PERP/book', {
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(4500)]),
        });
        if (request.signal.aborted) return;
        const remaining = 8000 - Math.abs(Date.now() - q.at);
        if (!(remaining > 0 && q.slot > lastSlot && q.bids.length && q.asks.length && q.bid < q.ask)) return;
        lastSlot = q.slot;
        clearTimeout(expiry);
        expiry = setTimeout(() => setDelayed(true), remaining);
        setQuote(q);
        setDelayed(false);
      } catch {
        // Keep the last valid book until the next sample. Its expiry timer marks it delayed.
      } finally {
        if (!request.signal.aborted) refresh = setTimeout(sample, 2000);
      }
    }
    function stop() {
      controller?.abort();
      clearTimeout(refresh);
      clearTimeout(expiry);
    }
    function sync() {
      stop();
      if (visible && !document.hidden) void sample();
      else if (lastSlot) setDelayed(true);
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    });
    observer.observe(panel.current!);
    document.addEventListener('visibilitychange', sync);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', sync);
      stop();
    };
  }, [asset]);

  const book = quote ?? recorded;
  const status = quote ? (delayed ? 'Delayed' : 'Live') : recorded ? 'Recorded' : 'Waiting';
  return (
    <div className="lab-book" ref={panel} data-asset={asset}>
      <div className="lab-market">
        <img src="/phoenix-mark.svg" alt="" width="12" height="13" />
        <strong>{asset}-PERP</strong>
        <span>Phoenix</span>
        {book && <time dateTime={new Date(book.at).toISOString()}>{clock(book.at)}</time>}
        <span className="lab-feed" data-live={status === 'Live'}>{status}</span>
      </div>
      {book && <Depth book={book} asset={asset} />}
    </div>
  );
}

function Depth({ book, asset }: { book: TerminalQuote; asset: BookProps['asset'] }) {
  const { bid, ask, bids, asks } = book;
  const depth = Math.min(8, Math.max(bids.length, asks.length));
  const max = Math.max(1, ...[...bids.slice(0, depth), ...asks.slice(0, depth)].map(level => level[1]));
  return (
    <>
      <div className="lab-quote">
        <div>Best bid<strong>{price.format(bid)}</strong></div>
        <div>Spread<strong>{price.format(ask - bid)}</strong></div>
        <div>Best ask<strong>{price.format(ask)}</strong></div>
      </div>
      <table aria-label={'Phoenix ' + asset + '-PERP order book'}>
        <thead><tr><th>Size ({asset})</th><th>Bid ($)</th><th>Ask ($)</th><th>Size ({asset})</th></tr></thead>
        <tbody>
          {Array.from({ length: depth }, (_, i) => {
            const buy = bids[i], sell = asks[i];
            return (
              <tr key={i}>
                <td>{buy && size.format(buy[1])}</td>
                <td>{buy && <><i style={{ transform: 'scaleX(' + buy[1] / max + ')' }} />{price.format(buy[0])}</>}</td>
                <td>{sell && <><i style={{ transform: 'scaleX(' + sell[1] / max + ')' }} />{price.format(sell[0])}</>}</td>
                <td>{sell && size.format(sell[1])}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}
