import { registerXLogin } from './x-login.ts';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { isAddress } from '@solana/kit';
import { verifyWalletMessage } from './devnet-wallet.ts';
import type { openTheses } from './thesis-store.ts';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const cookie = (r: FastifyRequest, name: string) =>
  r.headers.cookie
    ?.split('; ')
    .find((v) => v.startsWith(name + '='))
    ?.slice(name.length + 1) ?? '';

export function workspaceIdentity(app: FastifyInstance, folder: string, store: ReturnType<typeof openTheses>) {
  const db = new DatabaseSync(join(folder, 'identity.sqlite'));
  db.exec(
    'CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, wallet TEXT NOT NULL, expires INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS challenges (id TEXT PRIMARY KEY, wallet TEXT NOT NULL, origin TEXT NOT NULL, message TEXT NOT NULL, expires INTEGER NOT NULL)',
  );
  app.addHook('onClose', async () => db.close());
  const audience = new URL(process.env.V0CAP_ARENA_ORIGIN || 'https://v0cap.trade').origin;
  function originOf(request: FastifyRequest) {
    const origin = request.headers.origin;
    return origin === audience ||
      (process.env.NODE_ENV !== 'production' && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin ?? ''))
      ? origin
      : undefined;
  }
  const options = (origin: string, seconds: number) =>
    '; HttpOnly; SameSite=Strict; Path=/api; Max-Age=' + seconds + (origin.startsWith('https:') ? '; Secure' : '');
  function session(r: FastifyRequest) {
    const token = cookie(r, 'v0session');
    if (!/^[\w-]{43}$/.test(token)) return;
    return db.prepare('SELECT wallet FROM sessions WHERE id=? AND expires>?').get(hash(token), Date.now())?.wallet as
      string | undefined;
  }
  function sessionCookie(owner: string, origin: string) {
    const token = randomBytes(32).toString('base64url');
    db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hash(token), owner, Date.now() + 86400000);
    return 'v0session=' + token + options(origin, 86400);
  }
  const xEnabled = registerXLogin(app, db, { origin: originOf, session, sessionCookie, cookie });
  function account(request: FastifyRequest) {
    const key = session(request);
    if (!key) return;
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
  app.get('/api/identity', async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = account(request);
    return {
      signedIn: !!user,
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
