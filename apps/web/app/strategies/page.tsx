import ProductNav from '../product-nav';
import { StrategyTemplates } from '../strategy-templates';
import '../product.css';
import '../landing-guide.css';

export const metadata = { title: 'Strategy library | v0cap' };

export default function StrategiesPage() {
  return (
    <div className="product strategy-library-page">
      <ProductNav />
      <main><StrategyTemplates library /></main>
    </div>
  );
}
