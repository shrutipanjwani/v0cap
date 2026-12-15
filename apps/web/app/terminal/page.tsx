import { buildPhoenixStrategyGraph } from '@market-reps/execution/phoenix/strategy-graph';
import { recorded } from '../recorded-discovery';
import Link from 'next/link';
import RecordedSignals from './recorded-signals';
import { SavedRound } from './decision-nav';
import RunSignals from './run-signals';
import ReplayGate from '../replay-gate';
import DispersionArena from '../dispersion-arena';
import EventReceipt from './event-receipt';
import MarketDesk from './market-desk';
import './desk.css';
import './markets.css';
import ThesisPanel from '../thesis-panel';
import '../product.css';
import '../workspace-arena.css';
export default async function TerminalPage({
  searchParams,
}: {
  searchParams: Promise<{
    decision?: string;
    market?: string;
    simulation?: string;
    view?: string;
    workspace?: string;
    run?: string;
    round?: string;
    sequence?: string;
    replay?: string;
    selection?: string;
    limits?: string;
  }>;
}) {
  const params = await searchParams;
  const { market, view } = params;
  if (params.simulation && params.sequence)
    return (
      <div className="product internal-app discover-page">
        <main className="discovery-shell arena-discover">
          <EventReceipt id={params.simulation} sequence={params.sequence} />
        </main>
      </div>
    );
  if (params.sequence && params.replay === 'dispersion')
    return (
      <div className="product internal-app experiment-page">
        <ReplayGate>
          <main>
            <DispersionArena {...params} terminal />
          </main>
        </ReplayGate>
      </div>
    );
  return (
    <div
      className={
        view === 'workspace' ? 'internal-app workspace-page' : 'product internal-app terminal-layout'
      }
    >
      {(view === 'signals' || params.workspace) && view !== 'workspace' && (
        <nav className="desk-views" aria-label="Market views">
          <Link
            aria-current={!params.workspace && view !== 'signals' && view !== 'panes' ? 'page' : undefined}
            href="/terminal"
          >
            Live markets
          </Link>
          <Link
            aria-current={view === 'signals' || params.workspace ? 'page' : undefined}
            href="/terminal?view=signals"
          >
            Trade decisions
          </Link>
        </nav>
      )}
      {params.workspace && params.round ? (
        <SavedRound
          key={params.workspace + params.round}
          workspace={params.workspace}
          round={params.round}
          selection={params.selection}
        />
      ) : params.workspace && params.run ? (
        <RunSignals
          key={params.workspace + params.run}
          workspace={params.workspace}
          run={params.run}
          sequence={params.sequence}
          selection={params.selection}
        />
      ) : view === 'signals' ? (
        <RecordedSignals
          decision={params.decision}
          graph={buildPhoenixStrategyGraph(recorded.comparisons[0]?.sides.map((s) => s.variant.draft) ?? [])}
        />
      ) : view === 'workspace' ? (
        <main className="workspace-shell">
          <ThesisPanel />
        </main>
      ) : (
        <MarketDesk entryMarket={market} />
      )}
    </div>
  );
}
