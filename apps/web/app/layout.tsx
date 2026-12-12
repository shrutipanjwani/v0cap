import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '@fontsource/instrument-serif/latin-400.css';
import '@fontsource/instrument-serif/latin-400-italic.css';
import '@fontsource-variable/dm-sans';
import EmbeddedFunction from './embedded-function';
import './market-reps.css';

export const metadata: Metadata = {
  title: 'v0cap.trade | From v0 replay to real capital',
  description: 'Draft and compare perp strategy revisions using recorded Phoenix order books and fills.',
};

export const viewport: Viewport = { themeColor: '#f7f3e9' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en" data-scroll-behavior="smooth"><body suppressHydrationWarning><EmbeddedFunction/>{children}</body></html>;
}
