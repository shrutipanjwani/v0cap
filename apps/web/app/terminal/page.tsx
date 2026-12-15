import ReplayGate from '../replay-gate';
import DispersionArena from '../dispersion-arena';
import ProductNav from '../product-nav';
import EventReceipt from './event-receipt';
import Terminal from './terminal';
import ThesisPanel from '../thesis-panel';
import '../product.css';
import '../workspace-arena.css';
export default async function TerminalPage({ searchParams }: { searchParams: Promise<{ market?: string; simulation?: string; view?: string; workspace?:string;run?:string;sequence?:string;replay?:string;selection?:string;limits?:string }> }) {
  const params = await searchParams;
  const {market,view} = params;
  if(params.simulation && params.sequence)return <div className="product internal-app discover-page"><ProductNav/><main className="discovery-shell arena-discover"><EventReceipt id={params.simulation} sequence={params.sequence}/></main></div>;
  if (params.sequence && (params.replay==='dispersion' || (params.workspace && params.run))) return <div className="product internal-app experiment-page"><ProductNav/><main>{params.replay==='dispersion' ? <ReplayGate><DispersionArena {...params} terminal/></ReplayGate> : <DispersionArena key={[params.workspace,params.run,params.sequence].join('/')} {...params} terminal/>}</main></div>;
  return (
    <div className={view === 'workspace' ? 'internal-app workspace-page' : 'product internal-app terminal-layout'}>
      <ProductNav />
      {view === 'workspace' ? <main className="workspace-shell"><ThesisPanel /></main> : <Terminal entryMarket={market} />}
    </div>
  );
}
