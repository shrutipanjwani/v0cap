'use client';
import { useEffect } from 'react';
export default function LegacyAnchor() {
  useEffect(() => {
    const h = location.hash;
    if (h === '#decision-inspector' || h === '#recorded-round') location.replace('/docs#replay');
    else if (h === '#saved-thesis') location.replace('/terminal?view=workspace' + h);
    else if (h === '#arena' || h === '#public-runs') location.replace('/arena');
  }, []);
  return null;
}
