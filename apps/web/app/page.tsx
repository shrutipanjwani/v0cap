import { Suspense } from 'react';
import { publicArenaSnapshot } from './public-arena-snapshot';
import type { ArenaSimulation } from '@market-reps/arena-contract';
import RecordedRoundHero from './recorded-round-hero';
import { LandingGuide, LandingFooter } from './landing-guide';
import './landing-guide.css';
import PhoenixBook from './phoenix-book';
import './lab-intro.css';
import ProductNav from './product-nav';
import type { BookLevel, RecordedRound } from '@market-reps/arena-contract';
import round from './recorded-round.json';
import TerminalShowcase from './terminal/terminal-showcase';
import SimulationHome from './simulation-home';
import LegacyAnchor from './legacy-anchor';
import './product.css';
import './simulation-home.css';

const levels = (side: number[][]): BookLevel[] => side.slice(0, 8).map(([price, size]) => [price, size]);
const frames = round.comparisons.flatMap(({ book, sides }) => {
  if (!book?.bids.length || !book.asks.length) return [];
  return [
    {
      quote: {
        at: book.receivedAt,
        slot: book.slot,
        bid: book.bids[0][0],
        ask: book.asks[0][0],
        bids: levels(book.bids),
        asks: levels(book.asks),
      },
      readings: sides[1].signals,
      result: sides[0].decision.result,
    },
  ];
});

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
          <PhoenixBook asset="SOL" recorded={frames.at(-1)?.quote} />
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
      recorded={<RecordedRoundHero round={round as RecordedRound} />}
      recordedMarket={round.instrument.symbol}
      guide={<LandingGuide />}
    >
      <TerminalShowcase frames={frames} market={round.instrument.symbol} />
    </SimulationHome>
  );
}

async function PublishedHomeArena() {
  return <HomeArena initial={await publicArenaSnapshot()} />;
}
