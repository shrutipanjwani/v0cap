import { publicArenaSnapshot } from '../public-arena-snapshot';
import DispersionArena from '../dispersion-arena';
import ReplayGate from '../replay-gate';
import Discovery from '../discovery';
import RecordedComparison from '../recorded-comparison';
import ProductNav from '../product-nav';
import ArenaBoard from '../arena-board';
import '../product.css';
import '../simulation-home.css';
export default async function ArenaPage({ searchParams }: { searchParams: Promise<{ cohort?:string; simulation?: string; decision?: string; market?:string;workspace?:string;run?:string;replay?:string;selection?:string;limits?:string }> }) {
  const params = await searchParams;
  const {simulation,decision} = params;
  const experiment = params.replay==='dispersion' || !!params.workspace;
  const initial=experiment || params.replay==='recorded-sol' ? undefined : await publicArenaSnapshot();
  return <div className={'product internal-app '+(experiment?'experiment-page':'discover-page')}><ProductNav/>
    {experiment ? <main>{params.workspace ? <DispersionArena key={[params.workspace,params.run].join('/')} {...params}/> :
      <ReplayGate><DispersionArena {...params}/></ReplayGate>}</main>
      : params.replay==='recorded-sol' ? <ReplayGate><RecordedComparison decision={decision}/></ReplayGate>
      : simulation ? <main><ArenaBoard initial={initial} simulation={simulation} decision={Number(decision)}/></main>
      : <Discovery initial={initial} cohort={params.cohort}/>}
  </div>;
}
