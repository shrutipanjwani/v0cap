import ProductNav from '../product-nav';
import Terminal from './terminal';
import '../product.css';
export default async function TerminalPage({ searchParams }: { searchParams: Promise<{ market?: string }> }) {
  const { market } = await searchParams;
  return (
    <div className="product terminal-layout">
      <ProductNav />
      <Terminal entryMarket={market} />
    </div>
  );
}
