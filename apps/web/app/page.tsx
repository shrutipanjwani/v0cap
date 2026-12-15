import { Suspense } from 'react';
import { publicArenaSnapshot } from './public-arena-snapshot';
import type { ArenaSimulation } from '@market-reps/arena-contract';
import RecordedRoundHero from './recorded-round-hero';
import { LandingGuide, LandingFooter } from './landing-guide';
import './landing-guide.css';
import PhoenixBook from './phoenix-book';
import './lab-intro.css';
import ProductNav from './product-nav';
import { recorded as round, recordedEvents } from './recorded-discovery';
import TerminalShowcase from './terminal/terminal-showcase';
import SimulationHome from './simulation-home';
import LegacyAnchor from './legacy-anchor';
import './product.css';
import './simulation-home.css';
import './terminal/terminal-showcase.css';

const book = round.comparisons.findLast(w => w.book?.bids.length && w.book.asks.length)?.book;
const quote = book ? {
  at: book.receivedAt,
  slot: book.slot,
  bid: book.bids[0][0],
  ask: book.asks[0][0],
  bids: book.bids.slice(0, 8),
  asks: book.asks.slice(0, 8),
} : undefined;

const split = round.comparisons.find(w => w.at === recordedEvents[0]?.at);
const control = split?.sides[0].decision;
const filtered = split?.sides[1];
const example = split?.at && control?.entry && control.netPnlUsd != null && filtered?.signals.length === 2
  ? { at: split.at, filled: control.entry.filledSol, net: control.netPnlUsd,
      momentum: filtered.signals[0], basis: filtered.signals[1] }
  : null;

export const viewport = { themeColor: '#050505', colorScheme: 'dark' };

export default function Home() {
  return (
    <div className="product simulation-home landing-page">
      <ProductNav />
      <LegacyAnchor />
      <section className="lab-intro" aria-labelledby="lab-title">
        <div className="lab-copy">
          <h1 id="lab-title">A private strategy lab <em>for perps.</em></h1>
          <p>An algorithmic trading framework for Solana perps. Replay every tick. Paper trade 24/7 against Phoenix’s live order book with real prices, fees and funding. Rank your strategies and choose which ones your agent takes live.</p>
        </div>
        <div className="lab-books">
          <PhoenixBook asset="SOL" recorded={quote} />
          <PhoenixBook asset="BTC" />
        </div>
      </section>
      <Suspense fallback={<HomeArena />}>
        <PublishedHomeArena />
      </Suspense>
      <LandingFooter />
    </div>
  );
}

function HomeArena({ initial }: { initial?: ArenaSimulation[] }) {
  return (
    <SimulationHome
      initial={initial}
      recorded={<RecordedRoundHero round={round} />}
      recordedMarket={round.instrument.symbol}
      guide={<LandingGuide />}
    >
      {example && <TerminalShowcase example={example} market={round.instrument.symbol} />}
    </SimulationHome>
  );
}

async function PublishedHomeArena() {
  return <HomeArena initial={await publicArenaSnapshot()} />;
}
