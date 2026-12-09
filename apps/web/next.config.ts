import type { NextConfig } from 'next';

const apiOrigin = new URL(process.env.MARKET_REPS_API_URL || 'http://127.0.0.1:8080').origin;

const config: NextConfig = {
  devIndicators: false,
  poweredByHeader: false,
  async rewrites() {
    return [
      { source: '/replay.json', destination: `${apiOrigin}/replay.json` },
      { source: '/api/:path*', destination: `${apiOrigin}/api/:path*` },
    ];
  },
};

export default config;
