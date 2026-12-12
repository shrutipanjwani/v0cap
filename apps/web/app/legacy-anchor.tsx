'use client';
import { useEffect } from 'react';
export default function LegacyAnchor() {
  useEffect(() => {
    const h = location.hash;
    if (h === '#decision-inspector' || h === '#recorded-round') location.replace('/round' + h);
    else if (h === '#saved-thesis') location.replace('/workspace' + h);
    else if (h === '#arena') location.replace('/arena');
  }, []);
  return null;
}
