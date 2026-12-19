import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  addCard,
  CardsError,
  listCards,
  listRarities,
  listSets,
  removeCard,
  reorderCard,
  summarizeCards,
  updateCard,
} from './cards.ts';
import {
  createCollection,
  deleteCollection,
  listCollections,
  renameCollection,
} from './collections.ts';
import type { Oidc } from './oidc.ts';

export interface AppOptions {
  db: DatabaseSync;
  oidc: Oidc;
  /** Public origin, e.g. https://pullbinder.example.com (no trailing slash). */
  baseUrl: string;
  /** Garmr calls /auth/garmr-logout with these credentials (HTTP Basic). */
  clientId: string;
  clientSecret: string;
  /** The built Angular app; when unset only the API is served. */
  staticDir?: string;
  now?: () => number;
}

const SESSION_COOKIE = 'pb_session';
const LOGIN_COOKIE = 'pb_login';
const SESSION_SECONDS = 14 * 24 * 3600;
const ATTEMPT_SECONDS = 10 * 60;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/** Only an in-app path is allowed as a return target (no open redirects). */
export function safeReturnUrl(url: string | null): string {
  return url && url.startsWith('/') && !url.startsWith('//') && !url.startsWith('/\\')
    ? url
    : '/collection';
}

function equal(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function cookies(req: IncomingMessage): Record<string, string> {
  return Object.fromEntries(
    (req.headers.cookie ?? '')
      .split(';')
      .map((part) => part.trim().split('='))
      .filter(([name, value]) => name && value !== undefined)
      .map(([name, ...value]) => [name, value.join('=')]),
  );
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 16_384) throw new CardsError('bad-request');
    chunks.push(chunk as Buffer);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {
    // falls through
  }
  throw new CardsError('bad-request');
}

const STATUS = {
  'bad-request': 400,
  'not-found': 404,
  'name-taken': 409,
  'quantity-limit': 422,
  'default-collection': 422,
} as const;

export function createApp(options: AppOptions): RequestListener {
  const { db, oidc, baseUrl, clientId, clientSecret, staticDir } = options;
  const now = options.now ?? Date.now;
  const secure = baseUrl.startsWith('https:') ? '; Secure' : '';

  const json = (res: ServerResponse, status: number, body?: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  };
  const redirect = (res: ServerResponse, location: string, setCookie: string[] = []) => {
    res.writeHead(302, { location, 'set-cookie': setCookie, 'cache-control': 'no-store' });
    res.end();
  };
  const cookie = (name: string, value: string, seconds: number) =>
    `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${seconds}${secure}`;

  function sessionUser(req: IncomingMessage) {
    const token = cookies(req)[SESSION_COOKIE];
    if (!token) return null;
    return (
      (db
        .prepare(
          `select users.sub as id, users.email, users.name from sessions join users on users.sub = sessions.sub
           where token_hash = ? and expires_at > ?`,
        )
        .get(sha256(token), Math.floor(now() / 1000)) as
        { id: string; email: string; name: string } | undefined) ?? null
    );
  }

  async function login(url: URL, res: ServerResponse) {
    let attempt;
    try {
      attempt = await oidc.start();
    } catch (error) {
      // Garmr is down or misconfigured: show the login page's error, not a blank 500.
      console.error('Could not start sign-in', error);
      return redirect(res, '/login?error=signin');
    }
    db.prepare('delete from login_attempts where expires_at < ?').run(Math.floor(now() / 1000));
    db.prepare(
      'insert into login_attempts (state, verifier, nonce, return_url, expires_at) values (?, ?, ?, ?, ?)',
    ).run(
      attempt.state,
      attempt.verifier,
      attempt.nonce,
      safeReturnUrl(url.searchParams.get('returnUrl')),
      Math.floor(now() / 1000) + ATTEMPT_SECONDS,
    );
    // The cookie ties the callback to this browser, so a link someone else started cannot sign us in.
    redirect(res, attempt.url.toString(), [cookie(LOGIN_COOKIE, attempt.state, ATTEMPT_SECONDS)]);
  }

  async function callback(req: IncomingMessage, url: URL, res: ServerResponse) {
    const state = url.searchParams.get('state') ?? '';
    const clearLogin = cookie(LOGIN_COOKIE, '', 0);
    const row = db
      .prepare('select * from login_attempts where state = ? and expires_at > ?')
      .get(state, Math.floor(now() / 1000)) as
      { state: string; verifier: string; nonce: string; return_url: string } | undefined;
    db.prepare('delete from login_attempts where state = ?').run(state);
    if (!row || !equal(cookies(req)[LOGIN_COOKIE] ?? '', state)) {
      return redirect(res, '/login?error=signin', [clearLogin]);
    }
    try {
      const identity = await oidc.finish(new URL(`${baseUrl}${req.url}`), {
        state: row.state,
        nonce: row.nonce,
        verifier: row.verifier,
      });
      db.prepare(
        `insert into users (sub, email, name) values (?, ?, ?)
         on conflict (sub) do update set email = excluded.email, name = excluded.name`,
      ).run(identity.sub, identity.email, identity.name);
      const token = randomBytes(32).toString('base64url');
      db.prepare('delete from sessions where expires_at < ?').run(Math.floor(now() / 1000));
      db.prepare('insert into sessions (token_hash, sub, expires_at) values (?, ?, ?)').run(
        sha256(token),
        identity.sub,
        Math.floor(now() / 1000) + SESSION_SECONDS,
      );
      redirect(res, row.return_url, [cookie(SESSION_COOKIE, token, SESSION_SECONDS), clearLogin]);
    } catch (error) {
      console.error('Sign-in failed', error);
      redirect(res, '/login?error=signin', [clearLogin]);
    }
  }

  /** Garmr tells us a User signed out there (POST, HTTP Basic with this app's client credentials). */
  async function garmrLogout(req: IncomingMessage, res: ServerResponse) {
    const expected = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
    if (!equal(req.headers.authorization ?? '', expected))
      return json(res, 401, { error: 'unauthenticated' });
    const sub = new URLSearchParams(await readText(req)).get('sub');
    if (sub) db.prepare('delete from sessions where sub = ?').run(sub);
    json(res, 204);
  }

  async function api(req: IncomingMessage, url: URL, res: ServerResponse) {
    const user = sessionUser(req);
    if (!user) return json(res, 401, { error: 'unauthenticated' });
    const { pathname, searchParams } = url;
    const method = req.method ?? 'GET';
    try {
      if (pathname === '/api/session' && method === 'GET') return json(res, 200, user);
      if (pathname === '/api/owned-cards' && method === 'GET')
        return json(res, 200, listCards(db, user.id, searchParams));
      if (pathname === '/api/owned-cards' && method === 'POST') {
        return json(res, 201, addCard(db, user.id, await readJson(req)));
      }
      if (pathname === '/api/owned-cards/summary' && method === 'GET') {
        return json(res, 200, summarizeCards(db, user.id, searchParams));
      }
      if (pathname === '/api/owned-cards/sets' && method === 'GET')
        return json(res, 200, listSets(db, user.id, searchParams));
      if (pathname === '/api/owned-cards/rarities' && method === 'GET')
        return json(res, 200, listRarities(db, user.id, searchParams));
      if (pathname === '/api/collections' && method === 'GET')
        return json(res, 200, listCollections(db, user.id));
      if (pathname === '/api/collections' && method === 'POST')
        return json(res, 201, createCollection(db, user.id, await readJson(req)));
      const collection = /^\/api\/collections\/([\w-]+)$/.exec(pathname);
      if (collection && method === 'PATCH')
        return json(res, 200, renameCollection(db, user.id, collection[1], await readJson(req)));
      if (collection && method === 'DELETE') {
        deleteCollection(db, user.id, collection[1]);
        return json(res, 204);
      }
      const order = /^\/api\/owned-cards\/([\w-]+)\/order$/.exec(pathname);
      if (order && method === 'PUT') {
        reorderCard(db, user.id, order[1], await readJson(req));
        return json(res, 204);
      }
      const one = /^\/api\/owned-cards\/([\w-]+)$/.exec(pathname);
      if (one && method === 'PATCH')
        return json(res, 200, updateCard(db, user.id, one[1], await readJson(req)));
      if (one && method === 'DELETE') {
        removeCard(db, user.id, one[1]);
        return json(res, 204);
      }
      json(res, 404, { error: 'not-found' });
    } catch (error) {
      if (error instanceof CardsError) return json(res, STATUS[error.code], { error: error.code });
      console.error(error);
      json(res, 500, { error: 'unknown' });
    }
  }

  async function serveStatic(pathname: string, res: ServerResponse) {
    const root = staticDir!;
    let file = normalize(join(root, decodeURIComponent(pathname)));
    // Unknown paths are client-side routes: answer with the app shell.
    if (!file.startsWith(root + sep) || !existsSync(file) || statSync(file).isDirectory())
      file = join(root, 'index.html');
    const hashed = /-[A-Z0-9]{8}\.(js|css)$/.test(file);
    res.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff',
    });
    res.end(await readFile(file));
  }

  return async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', baseUrl);
      const { pathname } = url;
      const method = req.method ?? 'GET';
      if (pathname === '/health') return json(res, 200, { ok: true });
      if (pathname === '/auth/garmr-logout' && method === 'POST')
        return await garmrLogout(req, res);
      // Browsers send Origin on every non-GET request; refusing a different one blocks cross-site writes.
      if (method !== 'GET' && method !== 'HEAD' && req.headers.origin !== baseUrl) {
        return json(res, 403, { error: 'forbidden' });
      }
      if (pathname === '/auth/login' && method === 'GET') return await login(url, res);
      if (pathname === '/auth/callback' && method === 'GET') return await callback(req, url, res);
      if (pathname === '/auth/logout' && method === 'POST') {
        const token = cookies(req)[SESSION_COOKIE];
        if (token) db.prepare('delete from sessions where token_hash = ?').run(sha256(token));
        res.writeHead(204, { 'set-cookie': cookie(SESSION_COOKIE, '', 0) });
        return void res.end();
      }
      if (pathname.startsWith('/api/')) return await api(req, url, res);
      if (staticDir && (method === 'GET' || method === 'HEAD'))
        return await serveStatic(pathname, res);
      json(res, 404, { error: 'not-found' });
    } catch (error) {
      console.error(error);
      if (!res.headersSent) json(res, 500, { error: 'unknown' });
      else res.end();
    }
  };
}

async function readText(req: IncomingMessage): Promise<string> {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 4096) break;
  }
  return text;
}
