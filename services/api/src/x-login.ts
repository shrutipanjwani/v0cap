import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';

export function registerXLogin(
  app: FastifyInstance,
  db: DatabaseSync,
  auth: {
    origin: (r: FastifyRequest) => string | undefined;
    session: (r: FastifyRequest) => string | undefined;
    sessionCookie: (owner: string, origin: string) => string;
    cookie: (r: FastifyRequest, name: string) => string;
  },
) {
  const client = process.env.V0CAP_X_CLIENT_ID,
    secret = process.env.V0CAP_X_CLIENT_SECRET;
  const callback = '/api/identity/x/callback';
  const hash = (s: string) => createHash('sha256').update(s).digest('base64url');
  const random = () => randomBytes(32).toString('base64url');
  const stateCookie = (value: string, origin: string, age: number) =>
    'v0oauth=' +
    value +
    '; Path=' +
    callback +
    '; HttpOnly; SameSite=Lax; Max-Age=' +
    age +
    (origin.startsWith('https:') ? '; Secure' : '');
  db.exec(
    'CREATE TABLE IF NOT EXISTS x_accounts (id TEXT PRIMARY KEY, handle TEXT NOT NULL, wallet TEXT UNIQUE); CREATE TABLE IF NOT EXISTS x_flows (id TEXT PRIMARY KEY, browser TEXT NOT NULL, verifier TEXT NOT NULL, origin TEXT NOT NULL, owner TEXT, back TEXT NOT NULL, expires INTEGER NOT NULL)',
  );
  app.post<{ Body: { back?: string } }>('/api/identity/x/start', async (request, reply) => {
    const origin = auth.origin(request);
    if (!origin) return reply.code(403).send({ error: 'Open sign-in on v0cap.' });
    if (!client || !secret) return reply.code(503).send({ error: 'X sign-in is awaiting app configuration.' });
    const back = request.body?.back;
    const dest = typeof back === 'string' && back.length <= 1024 ? URL.parse(back,origin) : null;
    const returnTo = dest?.origin === origin && (['/arena','/terminal','/strategies'].includes(dest.pathname) ||
      /^\/connect\/[a-f0-9-]{36}$/.test(dest.pathname)) ? dest.pathname+dest.search : '/';
    const state = random(),
      browser = random(),
      verifier = random();
    db.prepare('DELETE FROM x_flows WHERE expires<=?').run(Date.now());
    db.prepare('INSERT INTO x_flows VALUES(?,?,?,?,?,?,?)').run(
      hash(state),
      hash(browser),
      verifier,
      origin,
      auth.session(request) ? createHash('sha256').update(auth.cookie(request, 'v0session')).digest('hex') : null,
      returnTo,
      Date.now() + 600000,
    );
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: client,
      redirect_uri: origin + callback,
      scope: 'users.read tweet.read',
      state,
      code_challenge: hash(verifier),
      code_challenge_method: 'S256',
    });
    return reply
      .header('Cache-Control', 'no-store')
      .header('Set-Cookie', stateCookie(browser, origin, 600))
      .send({ url: 'https://x.com/i/oauth2/authorize?' + query });
  });
  app.get<{ Querystring: { code?: string; state?: string } }>(callback, async (request, reply) => {
    reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
    const state = request.query.state;
    if (!client || !secret || typeof state !== 'string') return reply.code(400).send({ error: 'Restart X sign-in.' });
    const flow = db
      .prepare('DELETE FROM x_flows WHERE id=? AND browser=? AND expires>? RETURNING *')
      .get(hash(state), hash(auth.cookie(request, 'v0oauth')), Date.now());
    if (!flow) return reply.code(401).send({ error: 'X sign-in expired. Return to v0cap and try again.' });
    const origin = String(flow.origin),
      back = String(flow.back);
    const clear = stateCookie('', origin, 0);
    reply.header('Set-Cookie', clear);
    if (typeof request.query.code !== 'string') return reply.redirect(origin + back);
    try {
      const result = await fetch('https://api.x.com/2/oauth2/token', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        headers: {
          authorization: 'Basic ' + Buffer.from(client + ':' + secret).toString('base64'),
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: request.query.code,
          code_verifier: String(flow.verifier),
          redirect_uri: origin + callback,
        }),
      });
      if (!result.ok) throw Error();
      const token = await result.json();
      if (typeof token.access_token !== 'string') throw Error();
      const profile = await fetch('https://api.x.com/2/users/me', {
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        headers: { authorization: 'Bearer ' + token.access_token },
      });
      if (!profile.ok) throw Error();
      const { data } = await profile.json();
      if (
        typeof data?.id !== 'string' ||
        typeof data?.username !== 'string' ||
        !/^\d{1,32}$/.test(data?.id) ||
        !/^[A-Za-z0-9_]{1,15}$/.test(data?.username)
      )
        throw Error();
      const principal = 'x:' + data.id;
      const row = db.prepare('SELECT wallet FROM x_accounts WHERE id=?').get(data.id);
      const owner = flow.owner
        ? db.prepare('SELECT wallet FROM sessions WHERE id=? AND expires>?').get(flow.owner, Date.now())?.wallet
        : null;
      if (flow.owner && !owner) return reply.code(401).send({ error: 'Sign in again before linking X.' });
      const linking = owner && !String(owner).startsWith('x:') ? String(owner) : null;
      if ((owner && !linking && owner !== principal) || (linking && row?.wallet && row.wallet !== linking))
        return reply.code(409).send({ error: 'This account already has a different identity linked.' });
      if (linking && db.prepare('SELECT id FROM x_accounts WHERE wallet=? AND id!=?').get(linking, data.id))
        return reply.code(409).send({ error: 'This wallet is already linked to another X account.' });
      db.prepare(
        'INSERT INTO x_accounts VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET handle=excluded.handle,wallet=coalesce(x_accounts.wallet,excluded.wallet)',
      ).run(data.id, data.username, linking);
      return reply.header('Set-Cookie', [clear, auth.sessionCookie(principal, origin)]).redirect(origin + back);
    } catch {
      return reply.code(502).send({ error: 'X could not verify this login. Return to v0cap and try again.' });
    }
  });
  return Boolean(client && secret);
}
