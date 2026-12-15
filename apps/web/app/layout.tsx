import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '@fontsource-variable/dm-sans';
import Dashboard from './dashboard';
import EmbeddedFunction from './embedded-function';
import './market-reps.css';
import './internal-app.css';
import './dashboard-light.css';

export const metadata: Metadata = {
  title: 'v0cap.trade | Phoenix paper trading',
  description: 'Discover public paper simulations and test your own strategies against the Phoenix perp order book.',
};

export const viewport: Viewport = { themeColor: '#181819', colorScheme: 'dark' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en" data-scroll-behavior="smooth" suppressHydrationWarning><head><script dangerouslySetInnerHTML={{__html:"try{if(localStorage.getItem('v0cap:theme')==='light')document.documentElement.dataset.theme='light'}catch{}"}}/></head><body suppressHydrationWarning><EmbeddedFunction/><Dashboard>{children}</Dashboard></body></html>;
}
