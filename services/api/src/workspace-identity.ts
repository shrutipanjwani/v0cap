import { privyAuth } from './privy-auth.ts';
import { registerXLogin } from './x-login.ts';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { address, createSolanaRpc, isAddress } from '@solana/kit';
import { verifyWalletMessage } from './devnet-wallet.ts';
import type { openTheses } from './thesis-store.ts';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const cookie = (r: FastifyRequest, name: string) =>
  r.headers.cookie
    ?.split('; ')
    .find((v) => v.startsWith(name + '='))
    ?.slice(name.length + 1) ?? '';

export const arenaOrigin = new URL(process.env.V0CAP_ARENA_ORIGIN || 'https://v0cap.trade').origin;
const workspaceOrigins = new Set([arenaOrigin]);
for (const value of (process.env.V0CAP_ADDITIONAL_ARENA_ORIGINS ?? '').split(',')) {
  const origin = value.trim();
  if (!origin) continue;
  const url = new URL(origin);
  if (url.protocol !== 'https:' || origin !== url.origin || url.hostname.includes('*'))
    throw new Error('Additional workspace origins must be exact HTTPS origins.');
  workspaceOrigins.add(origin);
}

export function isWorkspaceOrigin(origin: string) {
  return workspaceOrigins.has(origin) ||
    (process.env.NODE_ENV !== 'production' && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin));
}

export function workspaceIdentity(app: FastifyInstance, folder: string, store: ReturnType<typeof openTheses>) {
  const db = new DatabaseSync(join(folder, 'identity.sqlite'));
  db.exec(
    'CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, wallet TEXT NOT NULL, expires INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS challenges (id TEXT PRIMARY KEY, wallet TEXT NOT NULL, origin TEXT NOT NULL, message TEXT NOT NULL, expires INTEGER NOT NULL)',
  );
  app.addHook('onClose', async () => db.close());
  db.exec(
    'CREATE TABLE IF NOT EXISTS privy_sessions(id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, profile TEXT NOT NULL) STRICT; PRAGMA foreign_keys=ON;',
  );
  const appId = process.env.PRIVY_APP_ID;
  const verifyPrivy =
    appId && process.env.PRIVY_APP_SECRET ? privyAuth(appId, process.env.PRIVY_APP_SECRET) : undefined;
  function originOf(request: FastifyRequest) {
    const origin = request.headers.origin;
    return origin && isWorkspaceOrigin(origin) ? origin : undefined;
  }
  const options = (origin: string, seconds: number) =>
    '; HttpOnly; SameSite=Strict; Path=/api; Max-Age=' + seconds + (origin.startsWith('https:') ? '; Secure' : '');
  function session(r: FastifyRequest) {
    const token = cookie(r, 'v0session');
    if (!/^[\w-]{43}$/.test(token)) return;
    return db.prepare('SELECT wallet FROM sessions WHERE id=? AND expires>?').get(hash(token), Date.now())?.wallet as
      string | undefined;
  }
  function sessionCookie(
    owner: string,
    origin: string,
    expires = Date.now() + 86400000,
    profile?: { owner: string; wallet: string | null; handle: string | null; keys: string[] },
  ) {
    const token = randomBytes(32).toString('base64url');
    db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hash(token), owner, expires);
    if (profile) db.prepare('INSERT INTO privy_sessions VALUES(?,?)').run(hash(token), JSON.stringify(profile));
    return 'v0session=' + token + options(origin, Math.max(0, Math.floor((expires - Date.now()) / 1000)));
  }
  const xEnabled = registerXLogin(app, db, { origin: originOf, session, sessionCookie, cookie });
  function account(request: FastifyRequest) {
    const key = session(request);
    if (!key) return;
    if (key.startsWith('did:privy:')) {
      const stored = db
        .prepare('SELECT profile FROM privy_sessions WHERE id=?')
        .get(hash(cookie(request, 'v0session')));
      return stored
        ? (JSON.parse(String(stored.profile)) as {
            owner: string;
            wallet: string | null;
            handle: string | null;
            keys: string[];
          })
        : undefined;
    }
    const row = key.startsWith('x:')
      ? db.prepare('SELECT * FROM x_accounts WHERE id=?').get(key.slice(2))
      : db.prepare('SELECT * FROM x_accounts WHERE wallet=?').get(key);
    const owner = row ? 'x:' + row.id : key;
    const wallet = row?.wallet ? String(row.wallet) : isAddress(key) ? key : null;
    return {
      owner,
      wallet,
      handle: row ? String(row.handle) : null,
      keys: [...new Set(wallet ? [owner, wallet] : [owner])],
    };
  }
  let config: { solana: boolean; twitter: boolean; checked: number } | undefined;
  app.get('/api/identity/privy/config', async (_request, reply) => {
    if (!appId || !verifyPrivy) return reply.code(503).send({ error: 'Privy is unavailable.' });
    if (!config || Date.now() - config.checked > 60_000) {
      try {
        const response = await fetch('https://auth.privy.io/api/v1/apps/' + encodeURIComponent(appId), {
          headers: { 'privy-app-id': appId },
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) throw Error();
        const settings = await response.json();
        config = {
          solana: settings.solana_wallet_auth === true,
          twitter: settings.twitter_oauth === true,
          checked: Date.now(),
        };
      } catch {
        return reply.code(503).send({ error: 'Could not load Privy sign-in methods.' });
      }
    }
    return { appId, solana: config.solana, twitter: config.twitter };
  });
  app.post('/api/identity/privy', async (request, reply) => {
    const origin = originOf(request);
    if (!origin) return reply.code(403).send({ error: 'Sign in from the workspace.' });
    if (!verifyPrivy) return reply.code(503).send({ error: 'Privy is unavailable.' });
    const token = /^Bearer ([A-Za-z0-9_.-]+)$/.exec(request.headers.authorization ?? '')?.[1];
    if (!token) return reply.code(401).send({ error: 'A Privy access token is required.' });
    let profile;
    try {
      profile = await verifyPrivy(token);
    } catch {
      return reply.code(401).send({ error: 'Privy could not verify this sign-in. Please try again.' });
    }
    const { expires, ...identity } = profile;
    const knownX = new Set(identity.keys.filter((key) => key.startsWith('x:')));
    for (const key of identity.keys) {
      if (!isAddress(key)) continue;
      const legacy = db.prepare('SELECT id,handle FROM x_accounts WHERE wallet=?').get(key);
      if (legacy) {
        knownX.add('x:' + legacy.id);
        identity.handle ??= String(legacy.handle);
      }
    }
    if (knownX.size > 1)
      return reply.code(409).send({ error: 'These sign-in methods belong to different linked accounts.' });
    const [x] = knownX;
    if (x) {
      const legacy = db.prepare('SELECT wallet FROM x_accounts WHERE id=?').get(x.slice(2));
      identity.keys = [...new Set([...identity.keys, x, ...(legacy?.wallet ? [String(legacy.wallet)] : [])])];
      if (typeof legacy?.wallet === 'string' && isAddress(legacy.wallet)) identity.wallet ??= legacy.wallet;
    }
    return reply
      .header('Cache-Control', 'no-store')
      .header('Set-Cookie', sessionCookie(identity.owner, origin, expires, identity))
      .send({ signedIn: true });
  });
  app.get('/api/identity/balances', async (request,reply) => {
    reply.header('Cache-Control','private, no-store');
    const user=account(request);
    if (!user) return reply.code(401).send({error:'Sign in to see wallet balances.'});
    if (!user.wallet || !isAddress(user.wallet)) return reply.code(409).send({error:'Link a Solana wallet to see balances.'});
    const rpc=createSolanaRpc(process.env.V0CAP_MAINNET_RPC_URL || 'https://api.mainnet-beta.solana.com');
    const wallet=user.wallet, options={abortSignal:AbortSignal.timeout(8000)};
    try {
      const [native,...groups]=await Promise.all([
        rpc.getBalance(wallet,{commitment:'confirmed'}).send(options),
        ...['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA','TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'].map(id=>
          rpc.getTokenAccountsByOwner(wallet,{programId:address(id)},{commitment:'confirmed',encoding:'jsonParsed'}).send(options))
      ] as const);
      const tokens=new Map<string,{raw:bigint;decimals:number}>();
      for (const group of groups) for (const row of group.value) {
        const data=row.account.data;
        if (!('parsed' in data)) continue;
        const {mint,tokenAmount}=data.parsed.info;
        const raw=BigInt(tokenAmount.amount);
        if(raw>0n)tokens.set(mint,{raw:(tokens.get(mint)?.raw??0n)+raw,decimals:tokenAmount.decimals});
      }
      const units=(n:bigint,d:number)=>{
        const text=String(n).padStart(d+1,'0');
        return d ? (text.slice(0,-d)+'.'+text.slice(-d)).replace(/0+$/,'').replace(/\.$/,'') : text;
      };
      return {wallet,asOf:Date.now(),assets:[{mint:'native',symbol:'SOL',amount:units(native.value,9)},
        ...Array.from(tokens,([mint,t])=>({mint,symbol:mint==='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'?'USDC':mint.slice(0,5)+'…'+mint.slice(-4),amount:units(t.raw,t.decimals)}))]};
    } catch {return reply.code(503).send({error:'Wallet balances are temporarily unavailable.'});}
  });
  app.get('/api/identity', async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = account(request);
    return {
      signedIn: !!user,
      privyAppId: verifyPrivy ? appId : null,
      xEnabled,
      wallet: user?.wallet ?? null,
      handle: user?.handle ?? null,
      workspaces: user?.keys.flatMap(store.walletTheses) ?? [],
    };
  });
  app.post<{ Body: { wallet?: string } }>('/api/identity/challenge', async (request, reply) => {
    const origin = originOf(request),
      address = request.body?.wallet;
    if (!origin || typeof address !== 'string' || !isAddress(address))
      return reply.code(400).send({ error: 'Choose a Solana wallet on the v0cap site.' });
    const nonce = randomUUID(),
      expires = Date.now() + 120000,
      secret = randomBytes(32).toString('base64url');
    const message = [
      origin + ' wants you to sign in to v0cap.',
      address,
      account(request)?.handle
        ? 'Link this wallet to @' + account(request)!.handle + ' on v0cap.'
        : 'Verify ownership of this research workspace.',
      'Nonce: ' + nonce,
      'Expires: ' + new Date(expires).toISOString(),
    ].join('\n');
    db.prepare('DELETE FROM challenges WHERE expires<=?').run(Date.now());
    db.prepare('INSERT INTO challenges VALUES(?,?,?,?,?)').run(hash(secret), address, origin, message, expires);
    return reply
      .header('Cache-Control', 'no-store')
      .header('Set-Cookie', 'v0challenge=' + secret + options(origin, 120))
      .send({ message });
  });
  app.post<{ Body: { signature?: string } }>('/api/identity/verify', async (request, reply) => {
    const origin = originOf(request),
      signature = request.body?.signature,
      id = hash(cookie(request, 'v0challenge'));
    const row = db.prepare('SELECT * FROM challenges WHERE id=? AND expires>?').get(id, Date.now());
    if (
      !origin ||
      row?.origin !== origin ||
      typeof signature !== 'string' ||
      !verifyWalletMessage(String(row.wallet), String(row.message), signature)
    )
      return reply.code(401).send({ error: 'Wallet verification failed or expired.' });
    if (!db.prepare('DELETE FROM challenges WHERE id=?').run(id).changes)
      return reply.code(409).send({ error: 'Challenge already used.' });
    const user = account(request);
    if (user?.owner.startsWith('x:')) {
      if (
        !String(row.message)
          .split('\n')
          .includes('Link this wallet to @' + user.handle + ' on v0cap.')
      )
        return reply.code(409).send({ error: 'Request a new wallet link from this account.' });
      const linked = db.prepare('SELECT id FROM x_accounts WHERE wallet=?').get(row.wallet);
      if ((linked && 'x:' + linked.id !== user.owner) || (user.wallet && user.wallet !== row.wallet))
        return reply.code(409).send({ error: 'This identity is already linked to another account.' });
      db.prepare('UPDATE x_accounts SET wallet=? WHERE id=?').run(row.wallet, user.owner.slice(2));
    }
    return reply
      .header('Cache-Control', 'no-store')
      .header('Set-Cookie', [sessionCookie(String(row.wallet), origin), 'v0challenge=' + options(origin, 0)])
      .send({ wallet: row.wallet });
  });
  app.post('/api/identity/logout', async (request, reply) => {
    const origin = originOf(request);
    if (!origin) return reply.code(403).send({ error: 'Use the workspace to sign out.' });
    db.prepare('DELETE FROM sessions WHERE id=?').run(hash(cookie(request, 'v0session')));
    return reply.header('Set-Cookie', 'v0session=' + options(origin, 0)).send({ signedOut: true });
  });
  return { account, originOf };
}
