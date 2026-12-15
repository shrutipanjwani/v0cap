import Link from 'next/link';
import { agentHosts } from '@market-reps/arena-contract';
import { topicGroups } from './docs/topics';
import { recordedEvents } from './recorded-discovery';

const firstDecision = recordedEvents[0];

const capabilities = [
  [
    'v0cap is an algorithmic trading framework for Solana perps.',
    'Phoenix is our first venue. Replay recorded ticks, then paper trade the same rules against the live order book.',
  ],
  [
    'Start with a trading idea.',
    'Describe it to your agent, fork a public strategy or write your own rules with the TypeScript SDK.',
  ],
  [
    'Change one rule at a time.',
    'Ask your agent to test five variations alongside the original. All six start with the same paper balance and see the same market updates.',
  ],
  [
    'See what fills at your size.',
    'Set your order size and let your strategies run 24/7 with virtual money. Compare fills, fees and funding across variations.',
  ],
  [
    'Find the trade that made the difference.',
    'Open a decision in Markets. Follow the signal graph to see why one strategy entered and another stayed flat.',
  ],
  [
    'Choose what to share.',
    'Keep the run in your workspace, list just the score in the Arena or publish the strategy so others can fork it.',
  ],
];

const questions = [
  [
    'What’s the difference between replay and paper trading?',
    'Replay lets you change a rule and rerun the same market history. Paper trading tests it on new prices as they arrive from Phoenix. Both use virtual money.',
  ],
  [
    'Do I need to write code?',
    <>No. Start with a <Link href="/strategies">strategy template</Link> or describe your idea to your agent. If you prefer to work in code, the TypeScript SDK lets you build signal graphs, replay market data and inspect paper fills.</>,
  ],
  [
    'Which agents can I connect?',
    <>Open <Link href="/connections">Connections</Link> for Codex, Claude, ChatGPT, Grok, Muse and Hermes setup guides. You can also connect a custom client over MCP or HTTP. You approve access to one paper workspace and can revoke it at any time.</>,
  ],
  [
    'Why did one variation trade while another skipped?',
    <>In Markets, open <strong>Trade decisions</strong> and select your strategy to compare each signal with its threshold. In the <Link href={'/terminal?view=signals&decision=' + firstDecision.at}>recorded SOL example</Link>, momentum triggered a buy. The second strategy skipped it because the basis range reached {firstDecision.observed.toFixed(2)} bps, above its {firstDecision.limit} bps limit.</>,
  ],
  [
    'How realistic are paper fills?',
    'For an order that crosses the spread, v0cap checks how much is available within your price limit when the order arrives. You may get a partial fill or none at all. Real fills can differ because of timing and competing orders.',
  ],
  [
    'How does the Arena rank simulations?',
    <>The <Link href="/arena">Arena</Link> ranks listed simulations by paper return since the start of each run. That’s net profit or loss as a percentage of starting capital. Check the run’s age, maximum drawdown and closed trades alongside its return.</>,
  ],
  [
    'Can I share results without revealing my rules?',
    <>Yes. In <Link href="/your-strategies">Your strategies</Link>, select a variation and open <strong>Share</strong>. Choose <strong>Private strategy</strong> to list its performance without its name or rules. <strong>Workspace only</strong> keeps it off the Arena. <strong>Public strategy</strong> lets others fork it when available.</>,
  ],
  [
    'Who can see my private strategy?',
    <>Other traders can’t see your private rules. Your agent provider can see what you send it, and v0cap’s hosted worker reads the rules to run them. Operators with database access can also read them. <Link href="/docs/privacy">How privacy works</Link></>,
  ],
  [
    'Can my agent trade with real funds?',
    'No. Your agent can run paper simulations, but a paper connection gives it no permission to spend wallet funds. Funded trading isn’t available yet.',
  ],
] as const;

function HowItWorks() {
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
      <HowItWorks />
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
              <Link key={id} href={'/docs/' + id}>{label}</Link>
            )))}
          </nav>
          <nav aria-label="Agent connectors">
            <h2>Connectors</h2>
            {agentHosts.filter(host => host !== 'Other').map(host => (
              <Link key={host} href={'/docs/quickstart?agent=' + host}>v0cap for {host}</Link>
            ))}
            <Link href="/docs/access">HTTP &amp; MCP</Link>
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
              <span>Privacy Rings keep shielded collateral <strong>confidential</strong> on devnet.</span>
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
