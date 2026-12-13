import type { NextConfig } from 'next';

const apiOrigin = new URL(process.env.MARKET_REPS_API_URL || 'http://127.0.0.1:8080').origin;
if (process.env.VERCEL === '1' && !apiOrigin.startsWith('https://')) {
  throw new Error('Set MARKET_REPS_API_URL to the hosted HTTPS API origin before building the workspace on Vercel.');
}

const config: NextConfig = {
  devIndicators: false,
  poweredByHeader: false,
  async rewrites() {
    return [
      ...(process.env.NODE_ENV === 'development' ? [
        { source: '/api/maker-pilot/:path*', destination: 'http://127.0.0.1:8081/api/maker-pilot/:path*' },
      ] : []),
      { source: '/replay.json', destination: `${apiOrigin}/replay.json` },
      { source: '/api/:path*', destination: `${apiOrigin}/api/:path*` },
    ];
  },
};

export default config;
