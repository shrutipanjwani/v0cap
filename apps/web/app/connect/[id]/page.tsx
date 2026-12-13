import ProductNav from '../../product-nav';
import Approval from '../approval';
import '../../product.css';
import '../../simulation-home.css';
export default async function Connect({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <div className="product simulation-home">
      <ProductNav />
      <Approval id={id} />
    </div>
  );
}
