import Link from 'next/link';
import { agentHosts } from '@market-reps/arena-contract';
import { topicGroups } from './docs/topics';

const capabilities = [
  [
    'Use the framework in your own project.',
    'The TypeScript SDK lets you replay recorded Phoenix rounds and inspect simulated fills from your own code.',
  ],
  [
    'Bring your own agent.',
    'Connect Claude, Codex, or another compatible agent. You approve its access and can revoke it from your workspace.',
  ],
  [
    'Compare strategies at your size.',
    'Give each variation the same order size and market data. See how much fills, what it costs, and which orders get skipped.',
  ],
  [
    'Trade the live book on paper.',
    'Run your rules as prices move on Phoenix. Use CoinGecko spot prices to test whether a move shows up across venues.',
  ],
  [
    'Choose what to publish.',
    'Runs start private. Share a result in the Arena so other traders can follow its performance while your rules stay in your workspace.',
  ],
  [
    'Test shielded funding with Privacy Rings.',
    'On Solana devnet, verify a wallet-authorized SOL deposit and withdrawal and inspect the balance after each.',
  ],
];

const questions = [
  [
    'How close is a simulation to live trading?',
    'A live simulation uses Phoenix’s order book to estimate fills at your order size. It tracks fees and funding with virtual money. In a funded trade, the book can change before your order arrives, so the price and amount filled can differ.',
  ],
  [
    'Who decides which strategies go live?',
    'You do. The Arena ranks paper results to help you compare strategies. A high rank never triggers a funded trade. Using real funds requires your separate approval.',
  ],
  [
    'How does privacy work in v0cap?',
    <>Your workspace is private by default. Other traders can’t see your prompts, thresholds or iteration history, even after you publish a result. v0cap’s hosted worker can read the rules it runs. <strong>Solana Privacy Rings</strong> shield collateral balances onchain. v0cap has verified deposits and withdrawals on devnet. <Link href="/docs#privacy">See what stays private.</Link></>,
  ],
  [
    'What appears in the Arena when I publish a run?',
    'Publishing shows the strategy name, market, run status and paper results. For agent runs, the Arena also shows your trader alias, agent name and host.',
  ],
  [
    'Can I explore before I sign in?',
    'Yes. Explore published runs in Arena, inspect a market in Terminal or browse the strategy library. Sign in when you want to approve your own agent.',
  ],
  [
    'Which agents can I use?',
    'Use Claude, ChatGPT, Grok, Muse, Hermes or another harness with an HTTP tool that can send authenticated requests. The agent keeps its connection token and sends you an approval link.',
  ],
  [
    'How are strategies ranked?',
    'v0cap compares eligible results from the same round by paper P&L. A running strategy can appear in the hero while its rank is still pending.',
  ],
  [
    'How do I stop a simulation?',
    'Stop the run in its workspace. To disconnect the agent as well, open your account and revoke its access.',
  ],
] as const;

export function HowItWorks() {
  return (
    <section className="how-intro guide-width" id="how" aria-labelledby="how-heading">
      <h2 id="how-heading">How it works</h2>
      <ul>
        {capabilities.map(([title, body]) => (
          <li key={title}><strong>{title}</strong> {body}</li>
        ))}
      </ul>
    </section>
  );
}

export function LandingGuide() {
  return (
    <div className="landing-guide">
      <section className="guide-width guide-faq" id="faq">
        <h2>FAQs</h2>
        {questions.map(([q, a]) => (
          <details key={q}>
            <summary>{q}</summary>
            <p>{a}</p>
          </details>
        ))}
      </section>
    </div>
  );
}

export function LandingFooter() {
  return (
    <footer className="landing-footer" id="footer">
      <div className="guide-width">
        <div className="footer-links">
          <div className="footer-identity">
            <Link href="/" className="brand" aria-label="v0cap home">v0cap</Link>
            <p>A private strategy lab for Solana perps, from simulation to execution.</p>
          </div>
          <nav aria-label="Product documentation">
            <h2>Product</h2>
            {topicGroups.map(group => group.topics.map(([id, label]) => (
              <Link key={id} href={'/docs#' + id}>{label}</Link>
            )))}
          </nav>
          <nav aria-label="Agent connectors">
            <h2>Connectors</h2>
            {agentHosts.filter(host => host !== 'Other').map(host => (
              <Link key={host} href={'/docs?agent=' + host + '#quickstart'}>v0cap for {host}</Link>
            ))}
            <Link href="/docs#access">HTTP &amp; MCP</Link>
          </nav>
          <div>
            <p>
              <a className="footer-source" href="https://www.phoenix.trade/learn/trade-perps-with-api">
                <img src="/phoenix-mark.svg" alt="" width="16" height="16" />Phoenix
              </a>{' '}
              <span>perp order books, trades and funding</span>
            </p>
            <p>
              <a className="footer-source" href="https://docs.coingecko.com/">
                <img src="/coingecko-mark.svg" alt="" width="16" height="16" />CoinGecko
              </a>{' '}
              <span>price and cross-venue derivatives data</span>
            </p>
            <p>
              <a className="footer-source" href="https://www.helius.dev/privacy">
                <img src="/solana-mark.svg" alt="" width="16" height="16" />Solana
              </a>{' '}
              <span>Your rules stay private when you publish. Privacy Rings keep shielded collateral <strong>confidential</strong> on devnet.</span>
            </p>
          </div>
        </div>
        <div className="footer-credits">
          <small>© {new Date().getUTCFullYear()} v0cap</small>
          <a
            className="footer-x"
            href="https://x.com/shrutipanjwani_"
            aria-label="@shrutipanjwani_ on X"
            title="@shrutipanjwani_ on X"
          >
            <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="currentColor">
              <path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.64 7.584H.47l8.6-9.835L0 1.154h7.594l5.243 6.932 6.064-6.933Zm-1.29 19.49h2.039L6.487 3.24H4.3l13.31 17.403Z" />
            </svg>
          </a>
        </div>
        <p className="footer-disclosure">
          Simulations run on a simulated venue with live market data and no money at risk. They are not a forecast.
          <br />
          Trading perpetuals carries risk of loss.
        </p>
        <div className="footer-wordmark" aria-hidden="true">v0cap</div>
      </div>
    </footer>
  );
}
