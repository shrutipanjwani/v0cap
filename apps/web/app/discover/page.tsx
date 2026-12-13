'use client';

import { useState } from 'react';
import ProductNav from '../product-nav';
import SimulationDirectory from '../simulation-directory';
import { usePublicSimulations } from '../use-public-simulations';
import '../product.css';
import '../simulation-home.css';

export default function DiscoverPage() {
  const { published, status } = usePublicSimulations();
  const [runningOnly, setRunningOnly] = useState(false);
  return (
    <div className="product discover-page">
      <ProductNav />
      <main>
        <SimulationDirectory discover published={published} status={status}
          runningOnly={runningOnly} setRunningOnly={setRunningOnly} />
      </main>
    </div>
  );
}
