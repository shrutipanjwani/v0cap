import Graph from './graph';
import '../../product.css';
export default async function PriceGraph({ searchParams }: { searchParams: Promise<{ market?: string }> }) {
  const { market } = await searchParams;
  return <Graph market={market ?? 'SOL-PERP'} />;
}
