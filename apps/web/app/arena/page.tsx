import ProductNav from '../product-nav';
import ArenaBoard from '../arena-board';
import '../product.css';
export default function ArenaPage() {
  return (
    <div className="product">
      <ProductNav />
      <main className="public-arena">
        <div className="arena-intro">
          <h1>Simulation Arena</h1>
          <a className="product-primary" href="/workspace?new=1">
            Start a simulation ↗
          </a>
        </div>
        <ArenaBoard />
      </main>
    </div>
  );
}
