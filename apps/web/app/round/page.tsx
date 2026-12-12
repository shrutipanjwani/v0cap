import type { RecordedRound } from '@market-reps/arena-contract';
import ProductNav from '../product-nav';
import RecordedRoundDemo from '../recorded-round-demo';
import recorded from '../recorded-round.json';
import '../recorded-round.css';
import '../product.css';
export default function Round() {
  return (
    <div className="replay-home">
      <ProductNav />
      <main className="desk-width">
        <RecordedRoundDemo round={recorded as RecordedRound} />
      </main>
    </div>
  );
}
