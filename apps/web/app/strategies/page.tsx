import {officialStrategies} from '@market-reps/arena-contract';
import {notFound} from 'next/navigation';
import CatalogReplay from '../catalog-replay';
import BtcStrategyReplay from '../btc-strategy-replay';
import {btcReplayId,btcReplayPresets} from '../btc-replay-presets';
import ReplayGate from '../replay-gate';
import ProductNav from '../product-nav';
import Discovery from '../discovery';
import '../product.css';
import '../landing-guide.css';

export const metadata = { title: 'Strategy library | v0cap' };

export default async function StrategiesPage({searchParams}:{searchParams:Promise<{replay?:string}>}) {
  const {replay}=await searchParams;
  const strategy=officialStrategies.find(s=>s.id===replay);
  const btcStrategy=btcReplayPresets.find(s=>btcReplayId(s)===replay);
  if(replay && !strategy && !btcStrategy)notFound();
  return (
    <div className="product internal-app strategy-library-page">
      <ProductNav />
      {replay ? <ReplayGate>{btcStrategy ? <BtcStrategyReplay key={replay} strategy={btcStrategy}/> : strategy && <CatalogReplay key={replay} strategy={strategy}/>}</ReplayGate>
        : <Discovery tab="strategies"/>}
    </div>
  );
}
