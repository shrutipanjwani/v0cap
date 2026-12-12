import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import './pilot.css';

export const dynamic = 'force-dynamic';

type PaperQuote = { clientOrderId: string; side: 'buy' | 'sell'; requestedBaseLots: string; limitPriceQuoteLotsPerSol: string;
  acknowledgedAt: number | null; filledBaseLots: string; unfilledBaseLots: string | null; endedAt: number | null; endedReason: string | null };
type PaperRun = { source: 'paper'; endedAt: number; quotes: PaperQuote[]; endingInventoryBaseLots: string;
  maxAbsoluteInventoryBaseLots: string; publicPrints: number; quoteLifecycleSha256: string };
type QueueModel = 'displayed-depth' | 'zero-queue' | 'trade-through';
type QueueTotals = { model: QueueModel; filledBaseLots: string; expiredOrders: number; expiredBaseLots: string };
type QueueRound = { round: number; from: number; to: number; publicPrints: number; bookGaps: number; fillGaps: number;
  runs: (QueueTotals & { quotes: PaperQuote[]; atPricePrints: number; throughPrints: number })[] };
type PaperStudy = { source: 'paper'; endedAt: number; windowSeconds: number; totals: QueueTotals[]; windows: QueueRound[]; inputSha256: string };

const sol = (lots: string | null) => lots === null ? '—' : (Number(lots) / 100).toFixed(2) + ' SOL';
const utc = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC' });
const reasons: Record<string, string> = {
  expired: 'Expired', filled: 'Filled', 'post-only-rejected': 'Pair rejected',
  'stale-market-data': 'Canceled on stale data', 'book-gap': 'Canceled on book gap', 'fill-gap': 'Canceled on trade feed gap',
  'end-of-tape': 'Canceled at rehearsal end', 'one-sided-or-locked-book': 'Canceled on invalid book',
};
const modelNames: Record<QueueModel, string> = { 'displayed-depth': 'Displayed depth', 'zero-queue': 'Zero queue', 'trade-through': 'Trade-through only' };

async function latestPaperReport<T extends { source: 'paper'; endedAt: number }>(file: 'paper-pilot.json' | 'paper-study.json') {
  const root = resolve(process.cwd(), '../../.market-reps/maker/paper-pilot');
  const folders = await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  const reports = await Promise.all(folders.filter(folder => folder.isDirectory()).map(async folder => {
    try { return JSON.parse(await readFile(resolve(root, folder.name, file), 'utf8')) as T; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }));
  const runs = reports.filter((report): report is Awaited<T> => report?.source === 'paper' && Number.isSafeInteger(report.endedAt));
  return runs.sort((a, b) => b.endedAt - a.endedAt)[0];
}

function QueueComparison({ study }: { study: PaperStudy }) {
  return <section className="pilot-review" aria-labelledby="paper-queue-comparison">
    <h2 id="paper-queue-comparison">Queue assumptions</h2>
    <p>{study.windows.length} independent {study.windowSeconds / 60}-minute rounds. Each starts flat and tests one quote pair on the same tape across models.</p>
    <div className="pilot-table-scroll"><table className="pilot-table">
      <thead><tr><th scope="col">Model</th><th scope="col">Filled</th><th scope="col">Expired</th></tr></thead>
      <tbody>{study.totals.map(row => <tr key={row.model}><th scope="row">{modelNames[row.model]}</th>
        <td>{sol(row.filledBaseLots)}</td><td>{row.expiredOrders} quotes · {sol(row.expiredBaseLots)}</td></tr>)}</tbody>
    </table></div>
    <p>Displayed depth puts the visible size ahead of the quote. Zero queue starts at the front. Trade-through only requires a public trade beyond the limit.</p>
    {study.windows.map(round => <details className="pilot-round" key={round.round}>
      <summary>{`Round ${round.round} · ${round.publicPrints} public trade records`}</summary>
      <p>{utc.format(round.from)} UTC to {utc.format(round.to)} UTC</p>
      {(round.bookGaps > 0 || round.fillGaps > 0) && <p>{round.bookGaps} book gaps · {round.fillGaps} trade feed gaps</p>}
      {round.runs[0].quotes.length ? round.runs[0].quotes.map(quote => <div className="pilot-order" key={quote.clientOrderId}>
        <strong>{quote.side === 'buy' ? 'Bid' : 'Ask'} · {sol(quote.requestedBaseLots)} at {(Number(quote.limitPriceQuoteLotsPerSol) / 1e6).toFixed(2)} USDC</strong>
        <p><code>{quote.clientOrderId}</code></p>
        <ul>{round.runs.map(run => {
          const result = run.quotes.find(row => row.clientOrderId === quote.clientOrderId);
          return result && <li key={run.model}>{modelNames[run.model]} · {sol(result.filledBaseLots)} filled
            {result.unfilledBaseLots !== null && <> · {sol(result.unfilledBaseLots)} left</>} · {reasons[result.endedReason ?? ''] ?? result.endedReason}
            {result.acknowledgedAt !== null && result.endedAt !== null && <> after {((result.endedAt - result.acknowledgedAt) / 1000).toFixed(1)}s</>}</li>;
        })}</ul>
      </div>) : <p>The data never supported a fresh two-sided quote in this window.</p>}
    </details>)}
    <p>Tape fingerprint <code>{study.inputSha256.slice(0, 12)}</code></p>
  </section>;
}

export default async function PaperPilotPage() {
  const [run, study] = await Promise.all([latestPaperReport<PaperRun>('paper-pilot.json'), latestPaperReport<PaperStudy>('paper-study.json')]);
  return <main className="pilot-page">
    <a className="brand pilot-brand" href="/">v0cap</a>
    <header><p className="pilot-kicker">Phoenix · SOL-PERP · Paper</p><h1>Maker rehearsal</h1>
      <p>One post-only bid and ask on recorded Phoenix market data. All order outcomes are simulated.</p></header>
    <dl className="pilot-limits">
      <div><dt>Current pilot per quote</dt><dd>0.01 SOL</dd></div>
      <div><dt>Current net inventory cap</dt><dd>±0.01 SOL</dd></div>
      <div><dt>Notional cap</dt><dd>$10 / quote</dd></div>
    </dl>
    {study && (!run || study.endedAt >= run.endedAt) ? <QueueComparison study={study} /> : run ? <section className="pilot-review" aria-labelledby="paper-order-evidence">
      <h2 id="paper-order-evidence">Last completed round</h2>
      <p>{utc.format(run.endedAt)} UTC · {run.publicPrints} public trade records</p>
      <p>Ending paper inventory <strong>{sol(run.endingInventoryBaseLots)}</strong></p>
      {run.quotes.length ? run.quotes.map(row => <div className="pilot-order" key={row.clientOrderId}>
        <strong>{row.side === 'buy' ? 'Bid' : 'Ask'} · {reasons[row.endedReason ?? ''] ?? row.endedReason ?? 'Pending'}</strong>
        <p>{sol(row.requestedBaseLots)} at {(Number(row.limitPriceQuoteLotsPerSol) / 1e6).toFixed(2)} USDC</p>
        <p>{row.acknowledgedAt === null ? 'No simulated acknowledgment' : 'Simulated acknowledgment'} · {sol(row.filledBaseLots)} filled
          {row.unfilledBaseLots !== null && <> · {sol(row.unfilledBaseLots)} left unfilled</>}</p>
        <p><code>{row.clientOrderId}</code></p>
      </div>) : <p>The data never supported a fresh two-sided quote in this window.</p>}
      <p>Replay fingerprint <code>{run.quoteLifecycleSha256.slice(0, 12)}</code></p>
    </section> : <p role="status">Waiting for a completed paper round.</p>}
    <p><a href="/pilot">Reload paper evidence</a></p>
  </main>;
}
