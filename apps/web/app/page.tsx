import Link from 'next/link';
import { redirect } from 'next/navigation';
import ProductNav from './product-nav';
import AgentEntry from './agent-entry';
import ArenaBoard from './arena-board';
import LegacyAnchor from './legacy-anchor';
import './product.css';

export default async function Home({ searchParams }: { searchParams: Promise<{ skip?: string }> }) {
  const { skip } = await searchParams;
  if (typeof skip === 'string') redirect('/workspace?skip=' + encodeURIComponent(skip) + '#saved-thesis');
  return (
    <div className="product">
      <ProductNav />
      <LegacyAnchor />
      <main className="product-home">
        <section className="product-hero">
          <div>
            <p className="product-label">
              PHOENIX PERPS <span>/</span> SOLANA
            </p>
            <h1>
              Find your edge.
              <br />
              <em>Trade it on paper.</em>
            </h1>
            <p className="product-lede">
              Put your strategies on the same Phoenix order book. See which fills at your size, what fees take, and how
              it holds up on fresh data.
            </p>
            <div className="hero-actions">
              <Link className="product-primary" href="/terminal">
                Open terminal ↗
              </Link>
              <AgentEntry />
            </div>
          </div>
          <div className="product-board-wrap">
            <ArenaBoard compact />
          </div>
        </section>
        <section className="product-workflow" aria-label="Research workflow">
          <div>
            <small>Research</small>
            <h2>Bring a thesis.</h2>
            <p>Use Claude Code or Codex to turn a market question into rules you can inspect.</p>
          </div>
          <div>
            <small>Forward trial</small>
            <h2>Freeze the rules.</h2>
            <p>Run variants on fresh Phoenix depth with shared CoinGecko perp context.</p>
          </div>
          <div>
            <small>Capital review</small>
            <h2>Inspect the fills.</h2>
            <p>Review exposure, funding and drawdowns before you give a strategy capital.</p>
          </div>
        </section>
      </main>
    </div>
  );
}
