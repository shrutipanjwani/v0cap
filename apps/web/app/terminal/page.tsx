import ProductNav from '../product-nav';
import Terminal from './terminal';
import ThesisPanel from '../thesis-panel';
import '../product.css';
export default async function TerminalPage({ searchParams }: { searchParams: Promise<{ market?: string; view?: string }> }) {
  const { market, view } = await searchParams;
  return (
    <div className={view === 'workspace' ? undefined : 'product terminal-layout'}>
      <ProductNav />
      {view === 'workspace' ? <main className="shell intro"><ThesisPanel /></main> : <Terminal entryMarket={market} />}
    </div>
  );
}
