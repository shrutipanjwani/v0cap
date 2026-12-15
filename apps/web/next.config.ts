import type { NextConfig } from 'next';

const apiOrigin = new URL(process.env.MARKET_REPS_API_URL || 'http://127.0.0.1:8080').origin;
const standalonePreview = process.env.V0CAP_FRONTEND_PREVIEW === '1' && !process.env.MARKET_REPS_API_URL;
if (!standalonePreview && process.env.VERCEL === '1' && !apiOrigin.startsWith('https://')) {
  throw new Error('Set MARKET_REPS_API_URL to the hosted HTTPS API origin before building the workspace on Vercel.');
}

const config: NextConfig = {
  devIndicators: false,
  poweredByHeader: false,
  async redirects() {
    return [
      { source: '/', has: [{ type: 'query', key: 'skip' }], destination: '/terminal?view=workspace#saved-thesis', permanent: false },
      { source: '/landing2', destination: '/', permanent: true },
      { source: '/workspace', destination: '/terminal?view=workspace', permanent: false },
    ];
  },
  async rewrites() {
    if (standalonePreview) return [
      { source: '/api/:path*', destination: '/preview-offline' },
      { source: '/replay.json', destination: '/preview-offline' },
    ];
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
