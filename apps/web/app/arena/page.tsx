import StrategyWorkspace from '../strategy-workspace';
import { publicArenaSnapshot } from '../public-arena-snapshot';
import DispersionArena from '../dispersion-arena';
import ReplayGate from '../replay-gate';
import Discovery from '../discovery';
import RecordedComparison from '../recorded-comparison';
import ArenaBoard from '../arena-board';
import '../product.css';
import '../simulation-home.css';
export default async function ArenaPage({ searchParams }: { searchParams: Promise<{ cohort?:string; simulation?: string; decision?: string; market?:string;workspace?:string;run?:string;replay?:string;selection?:string;limits?:string }> }) {
  const params = await searchParams;
  const {simulation,decision} = params;
  if(params.workspace)return <StrategyWorkspace key={params.workspace+'/'+params.run} workspace={params.workspace} runId={params.run} selection={params.selection}/>;
  const experiment = params.replay==='dispersion';
  const initial=experiment || params.replay==='recorded-sol' ? undefined : await publicArenaSnapshot();
  return <div className={'product internal-app '+(experiment?'experiment-page':'discover-page')}>
    {experiment ?
      <ReplayGate><main><DispersionArena {...params}/></main></ReplayGate>
      : params.replay==='recorded-sol' ? <ReplayGate><RecordedComparison decision={decision}/></ReplayGate>
      : simulation ? <main><ArenaBoard initial={initial} simulation={simulation} decision={Number(decision)}/></main>
      : <Discovery initial={initial} cohort={params.cohort}/>}
  </div>;
}
