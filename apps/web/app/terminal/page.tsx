import Link from 'next/link';
import RecordedSignals from './recorded-signals';
import RunSignals from './run-signals';
import ReplayGate from '../replay-gate';
import DispersionArena from '../dispersion-arena';
import EventReceipt from './event-receipt';
import Terminal from './terminal';
import ThesisPanel from '../thesis-panel';
import '../product.css';
import '../workspace-arena.css';
export default async function TerminalPage({ searchParams }: { searchParams: Promise<{ decision?:string;market?: string; simulation?: string; view?: string; workspace?:string;run?:string;sequence?:string;replay?:string;selection?:string;limits?:string }> }) {
  const params = await searchParams;
  const {market,view} = params;
  if(params.simulation && params.sequence)return <div className="product internal-app discover-page"><main className="discovery-shell arena-discover"><EventReceipt id={params.simulation} sequence={params.sequence}/></main></div>;
  if (params.sequence && params.replay==='dispersion') return <div className="product internal-app experiment-page"><ReplayGate><main><DispersionArena {...params} terminal/></main></ReplayGate></div>;
  return (
    <div className={view === 'workspace' ? 'internal-app workspace-page' : 'product internal-app terminal-layout'}>

      {view!=='workspace' && <nav className="desk-views" aria-label="Terminal views"><Link aria-current={!params.workspace && view!=='signals'?'page':undefined} href="/terminal">Market viewer</Link><Link aria-current={view==='signals'||params.workspace?'page':undefined} href="/terminal?view=signals">Decision inspector</Link></nav>}
      {params.workspace && params.run?<RunSignals key={params.workspace+params.run+(params.sequence??'')} workspace={params.workspace} run={params.run} sequence={params.sequence}/>:
        view==='signals'?<RecordedSignals decision={params.decision}/>:view === 'workspace' ? <main className="workspace-shell"><ThesisPanel /></main> : <Terminal entryMarket={market} />}
    </div>
  );
}
