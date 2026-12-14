import Link from 'next/link';
import PromptCopy from './prompt-copy';
import ReplayTemplates from './replay-templates';
import './strategy-templates.css';

const templates = [
  {
    market: 'NVDA-PERP',
    title: 'Momentum with a spread limit',
    summary: 'Test a 2 bps spread limit on momentum entries.',
    rule: 'Buy when the midpoint rises 2 bps in four seconds. Compare fills with and without a 2 bps spread limit.',
  },
  {
    market: 'GOLD-PERP',
    title: 'Gold range breakout',
    summary: 'Compare an eight-second breakout with a momentum entry.',
    rule: 'Buy when the midpoint breaks its previous eight-second high by 0.5 bps. Compare the return with a momentum entry at the same size.',
  },
  {
    market: 'SPY-PERP',
    title: 'Bid-side imbalance',
    summary: 'Compare entries at 55% and 65% bid depth.',
    rule: 'Buy when bids make up at least 65% of the top five book levels and the spread is at most 8 bps. Compare with a 55% bid threshold.',
  },
  {
    market: 'BTC-PERP',
    title: 'Buyer-led momentum',
    summary: 'Look for momentum backed by aggressive buyers.',
    rule: 'Test momentum entries when buyers account for at least 60% of taker volume and at least $1,000 has traded in 20 seconds. Compare with momentum alone.',
  },
  {
    market: 'SOL-PERP',
    title: 'Cross-venue agreement',
    summary: 'Filter entries by how closely perp venues agree on basis.',
    rule: 'Use CoinGecko derivatives data to compare momentum entries with and without a 5 bps cap on the range of perp basis across venues.',
  },
  {
    market: 'EURUSD-PERP',
    title: 'Depth at your order size',
    summary: 'Check whether the asks inside your price cap cover your order.',
    rule: 'Compare momentum entries with and without a rule that requires enough visible asks inside my price cap to fill the whole order.',
  },
];

export function StrategyTemplates({ library = false }: { library?: boolean }) {
  const Heading = library ? 'h1' : 'h2';
  const CardHeading = library ? 'h2' : 'h3';
  return (
    <section id="prompts" className="strategy-templates" aria-labelledby="templates-heading">
      <div className="template-content">
        <header className="template-intro">
          <Heading id="templates-heading">
            {library ? 'Strategy library' : 'Your prompt is the strategy.'}
          </Heading>
          <p>{library
            ? 'Copy a prompt into your agent to simulate its rules on Phoenix.'
            : 'Give your agent a simple rule or a wild idea to test in private. If it holds up on paper, you decide whether to put real money behind it.'}</p>
        </header>
        <div className={library ? 'template-grid' : 'template-grid template-preview'}>
          {templates.map(({ market, title, summary, rule }) => (
            <article key={title}>
              <span className="template-market">{market}</span>
              <CardHeading>{title}</CardHeading>
              <p>{library ? rule : summary}</p>
              <PromptCopy idea={`Run a paper simulation on ${market}. ${rule}`} />
            </article>
          ))}
        </div>
        {library ? <ReplayTemplates /> : <Link className="template-browse" href="/strategies">Browse strategy library</Link>}
      </div>
    </section>
  );
}
