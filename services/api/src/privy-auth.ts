import { createRemoteJWKSet, jwtVerify } from 'jose';
import { isAddress } from '@solana/kit';

type Linked = {
  type?: string;
  chain_type?: string;
  address?: string;
  subject?: string;
  username?: string;
  verified_at?: number;
  latest_verified_at?: number;
};
export function privyAuth(appId: string, secret: string) {
  const jwks = createRemoteJWKSet(
    new URL('https://auth.privy.io/api/v1/apps/' + encodeURIComponent(appId) + '/jwks.json'),
  );
  return async (token: string) => {
    const { payload } = await jwtVerify(token, jwks, {
      issuer: 'privy.io',
      audience: appId,
      algorithms: ['ES256'],
      requiredClaims: ['sub', 'sid', 'iat', 'exp'],
    });
    const did = payload.sub!;
    if (!/^did:privy:[A-Za-z0-9_-]+$/.test(did) || typeof payload.sid !== 'string')
      throw new Error('Invalid Privy session.');
    const response = await fetch('https://api.privy.io/v1/users/' + encodeURIComponent(did), {
      headers: {
        'privy-app-id': appId,
        authorization: 'Basic ' + Buffer.from(appId + ':' + secret).toString('base64'),
      },
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error('Privy identity lookup failed.');
    const user = (await response.json()) as { id: string; linked_accounts: Linked[] };
    if (user.id !== did || !Array.isArray(user.linked_accounts)) throw new Error('Invalid Privy profile.');
    const verified = user.linked_accounts.filter((a) => (a.latest_verified_at ?? a.verified_at ?? 0) > 0);
    const wallets = verified.flatMap((a) =>
      a.type === 'wallet' && a.chain_type === 'solana' && a.address && isAddress(a.address) ? [a.address] : [],
    );
    const x = verified.find(
      (a) => a.type === 'twitter_oauth' && typeof a.subject === 'string' && /^\d+$/.test(a.subject),
    );
    if (!wallets.length && !x) throw new Error('A verified Solana wallet or X identity is required.');
    return {
      owner: did,
      wallet: wallets[0] ?? null,
      handle: x?.username ?? null,
      keys: [did, ...wallets, ...(x ? ['x:' + x.subject] : [])],
      expires: payload.exp! * 1000,
    };
  };
}
