import { redirect } from 'next/navigation';
import { HowItWorks, LandingGuide, LandingFooter } from './landing-guide';
import './landing-guide.css';
import PromptCopy from './prompt-copy';
import ProductNav from './product-nav';
import type { BookLevel } from '@market-reps/arena-contract';
import round from './recorded-round.json';
import { StrategyTemplates } from './strategy-templates';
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

export default async function Home({ searchParams }: { searchParams: Promise<{ skip?: string }> }) {
  const { skip } = await searchParams;
  if (typeof skip === 'string') redirect('/workspace?skip=' + encodeURIComponent(skip) + '#saved-thesis');
  return (
    <div className="product simulation-home landing-page">
      <ProductNav landing />
      <LegacyAnchor />
      <SimulationHome guide={<LandingGuide />}>
        <HowItWorks />
        <StrategyTemplates />
        <TerminalShowcase frames={frames} market={round.instrument.symbol} />
      </SimulationHome>
      <LandingFooter />
      <PromptCopy mode="dock" />
    </div>
  );
}
