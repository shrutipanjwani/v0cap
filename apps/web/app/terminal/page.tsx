import ProductNav from '../product-nav';
import Terminal from './terminal';
import '../product.css';
export default function TerminalPage() {
  return (
    <div className="product terminal-layout">
      <ProductNav />
      <Terminal />
    </div>
  );
}
