import ProductNav from '../product-nav';
import ArenaBoard from '../arena-board';
import '../product.css';
import '../simulation-home.css';
export default async function ArenaPage({ searchParams }: { searchParams: Promise<{ simulation?: string }> }) {
  const { simulation } = await searchParams;
  return (
    <div className={simulation ? 'product' : 'product discover-page'}>
      <ProductNav />
      <main className={simulation ? 'public-arena' : undefined}>
        {simulation && <div className="arena-intro"><h1>Simulation results</h1><a href="/arena">All simulations</a></div>}
        <ArenaBoard simulation={simulation} />
      </main>
    </div>
  );
}
