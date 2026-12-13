import Graph from './graph';
import '../../product.css';
export default async function PriceGraph({ searchParams }: { searchParams: Promise<{ market?: string; mode?: string }> }) {
  const { market, mode } = await searchParams;
  return <Graph market={market ?? 'SOL-PERP'} live={mode === 'live'} />;
}
