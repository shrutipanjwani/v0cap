'use client';

import { Analytics, type BeforeSend } from '@vercel/analytics/next';

const publicPageView: BeforeSend = event => {
  const url = new URL(event.url);
  // Approval URLs contain one-time IDs. Workspace and run IDs live in the query.
  if (url.hostname !== 'v0cap.trade' || url.pathname.startsWith('/connect/')) return null;
  return { ...event, url: url.origin + url.pathname };
};

export default function SiteAnalytics() {
  return <Analytics beforeSend={publicPageView}/>;
}
