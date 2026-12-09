import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '@fontsource/instrument-serif/latin-400.css';
import '@fontsource/instrument-serif/latin-400-italic.css';
import '@fontsource-variable/dm-sans';
import './market-reps.css';

export const metadata: Metadata = {
  title: 'Market Reps | Review a trading setup',
  description: 'Try your SOL perp setup against the real Phoenix book before you trade.',
};

export const viewport: Viewport = { themeColor: '#f7f3e9' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
