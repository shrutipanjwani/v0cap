import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { labMetrics } from '@market-reps/arena-contract';
import '@fontsource-variable/inter';
import './docs.css';
import DocsNav from './nav';

export const metadata: Metadata = {
  title: { default: 'v0cap docs', template: '%s | v0cap docs' },
  description: 'Connect a paper agent, inspect Phoenix market signals and understand v0cap simulation results.',
};

export default function DocsLayout({children}:{children:ReactNode}) {
  const metrics = Object.entries(labMetrics).map(([key,{name, meaning}])=>({key, name, meaning}));
  return <div className="docs-site">
    <a href="#article" className="docs-skip">Skip to content</a>
    <DocsNav metrics={metrics}/>
    {children}
  </div>;
}
