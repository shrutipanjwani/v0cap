import Link from 'next/link';
import Article from './article';
import { RoundPlot } from '../recorded-comparison';
import { recorded, recordedEvents, currency, clock } from '../recorded-discovery';

function ReplayPreview(){
  const first=recordedEvents[0];
  return <figure className="docs-preview">
    <div><strong>{recorded.instrument.symbol}</strong><span>Phoenix · Recorded replay</span></div>
    <div className="docs-plot">
      <small>Realized paper P&amp;L</small>
      <RoundPlot/>
      <div>{recorded.variants.map(v=><span key={v.name}>{v.name} <b>{v.netPnlUsd==null?'Unscored':currency(v.netPnlUsd)}</b></span>)}</div>
    </div>
    <figcaption>{clock(first.at)} · Basis range {first.observed.toFixed(2)} bps · Limit {first.limit} bps</figcaption>
  </figure>;
}

export default function Overview(){
  return <Article id="" title="v0cap" sections={[
    {id:'start',title:'Getting started',body:<ul>
      <li><Link href="/docs/quickstart">Run your first paper strategy</Link> with your own agent.</li>
      <li><Link href="/docs/templates">Start from a template</Link> and change a single rule.</li>
    </ul>},
    {id:'research',title:'Market research',body:<p>Use <Link href="/docs/terminal">Markets</Link> to see the Phoenix order book. The <Link href="/docs/market-data">signal reference</Link> lists the inputs available to your strategy and where each one comes from.</p>},
    {id:'simulation',title:'Simulation',body:<p>In the <Link href="/docs/replay">recorded SOL replay</Link>, one variation entered while another skipped the trade. Inspect the observation that separated them, then see how <Link href="/docs/results">Arena rankings</Link> compare paper runs.</p>},
    {id:'workspace',title:'Workspace',body:<p>Review <Link href="/docs/access">agent access</Link>, <Link href="/docs/visibility">sharing settings</Link> and <Link href="/docs/privacy">collateral privacy</Link> before publishing a result.</p>},
  ]}>
    <p>An algorithmic trading framework for Solana perps. Replay market data, test variations against Phoenix’s live order book with virtual funds, and compare their results in the <Link href="/arena">Arena</Link>.</p>
    <p><strong>One strategy, two ways to test it.</strong> Replay a recorded decision to see why your strategy traded or stayed flat. Then run the same rules on live prices in a private paper workspace with <Link href="/connections">your agent</Link>.</p>
    <ReplayPreview/>
  </Article>;
}
