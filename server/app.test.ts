import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import type { Identity, Oidc } from './oidc.ts';

const ORIGIN = 'https://pb.test';
let server: Server;
let base: string;
let identity: Identity = { sub: '1', email: 'a@test', name: 'Ann' };

// Garmr is faked: start() hands out a fixed state and finish() answers with `identity`.
const oidc: Oidc = {
  start: async () => ({
    url: new URL('https://auth.test/oidc/auth'),
    state: 'st',
    nonce: 'n',
    verifier: 'v',
  }),
  finish: async () => identity,
};

before(async () => {
  server = createServer(
    createApp({
      db: openDb(':memory:'),
      oidc,
      baseUrl: ORIGIN,
      clientId: 'cid',
      clientSecret: 'sec',
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

/** Signs `who` in through the real login and callback routes and returns the session cookie. */
async function signIn(who: Identity): Promise<string> {
  identity = who;
  const login = await fetch(`${base}/auth/login?returnUrl=/search`, { redirect: 'manual' });
  assert.equal(login.headers.get('location'), 'https://auth.test/oidc/auth');
  const back = await fetch(`${base}/auth/callback?code=c&state=st`, {
    redirect: 'manual',
    headers: { cookie: 'pb_login=st' },
  });
  assert.equal(back.headers.get('location'), '/search');
  return back.headers
    .getSetCookie()
    .find((c) => c.startsWith('pb_session='))!
    .split(';')[0];
}

const call = (cookie: string, method: string, path: string, body?: unknown) =>
  fetch(`${base}${path}`, {
    method,
    headers: { cookie, origin: ORIGIN, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const card = {
  id: 'base1-4',
  name: 'Charizard',
  number: '4',
  setId: 'base1',
  setName: 'Base Set',
  imageBase: null,
};
const add = (cookie: string, over: object = {}) =>
  call(cookie, 'POST', '/api/owned-cards', {
    card,
    language: 'en',
    condition: 'near_mint',
    finish: 'holo',
    quantity: 1,
    ...over,
  });

test('the API needs a session, and the session is the Garmr identity', async () => {
  assert.equal((await fetch(`${base}/api/owned-cards`)).status, 401);
  const cookie = await signIn({ sub: '1', email: 'a@test', name: 'Ann' });
  const me = await call(cookie, 'GET', '/api/session');
  assert.deepEqual(await me.json(), { id: '1', email: 'a@test', name: 'Ann' });
});

test('a callback that does not belong to this browser is refused', async () => {
  await fetch(`${base}/auth/login`, { redirect: 'manual' });
  const stolen = await fetch(`${base}/auth/callback?code=c&state=st`, { redirect: 'manual' });
  assert.equal(stolen.headers.get('location'), '/login?error=signin');
});

test('returnUrl cannot leave the app', async () => {
  await fetch(`${base}/auth/login?returnUrl=//evil.test`, { redirect: 'manual' });
  const back = await fetch(`${base}/auth/callback?code=c&state=st`, {
    redirect: 'manual',
    headers: { cookie: 'pb_login=st' },
  });
  assert.equal(back.headers.get('location'), '/collection');
});

test('adding the same card twice grows one row; the cap is enforced', async () => {
  const cookie = await signIn({ sub: '2', email: 'b@test', name: 'Bo' });
  await add(cookie, { quantity: 2 });
  const second = await (await add(cookie, { quantity: 3 })).json();
  assert.equal(second.quantity, 5);
  assert.equal((await add(cookie, { quantity: 9999 })).status, 422);
  assert.equal((await add(cookie, { quantity: 0 })).status, 400);
  assert.equal((await add(cookie, { condition: 'mint' })).status, 400);
  const summary = await (await call(cookie, 'GET', '/api/owned-cards/summary')).json();
  assert.deepEqual(summary, { entries: 1, copies: 5 });
});

test('changing the Condition to an existing one merges the two rows', async () => {
  const cookie = await signIn({ sub: '3', email: 'c@test', name: 'Cy' });
  const a = await (await add(cookie, { quantity: 2 })).json();
  const b = await (await add(cookie, { condition: 'damaged', quantity: 1 })).json();
  const res = await (
    await call(cookie, 'PATCH', `/api/owned-cards/${b.id}`, { condition: 'near_mint' })
  ).json();
  assert.equal(res.merged, true);
  assert.equal(res.card.id, a.id);
  assert.equal(res.card.quantity, 3);
  const list = await (await call(cookie, 'GET', '/api/owned-cards?sort=name')).json();
  assert.equal(list.items.length, 1);
});

test('rarity is stored with the card, filters the list and feeds the options', async () => {
  const cookie = await signIn({ sub: '10', email: 'r@test', name: 'Ro' });
  await add(cookie, { card: { ...card, rarity: 'Rare Holo' } });
  await add(cookie, { card: { ...card, id: 'base1-5', name: 'Blastoise', rarity: 'Common' } });
  await add(cookie, { card: { ...card, id: 'base1-6', name: 'Plain', rarity: undefined } });
  const holo = await (await call(cookie, 'GET', '/api/owned-cards?rarity=Rare%20Holo')).json();
  assert.deepEqual(
    holo.items.map((c: { cardName: string }) => c.cardName),
    [card.name],
  );
  const options = await (await call(cookie, 'GET', '/api/owned-cards/rarities')).json();
  assert.deepEqual(options, ['Common', 'Rare Holo']);
});

test('changing the language updates the card, or merges with the same card in that language', async () => {
  const cookie = await signIn({ sub: '9', email: 'l@test', name: 'Li' });
  const a = await (await add(cookie, { quantity: 2 })).json();
  const b = await (await add(cookie, { language: 'ja', quantity: 1 })).json();
  const moved = await (
    await call(cookie, 'PATCH', `/api/owned-cards/${a.id}`, { language: 'fr' })
  ).json();
  assert.equal(moved.merged, false);
  assert.equal(moved.card.language, 'fr');
  const res = await (
    await call(cookie, 'PATCH', `/api/owned-cards/${b.id}`, { language: 'fr' })
  ).json();
  assert.equal(res.merged, true);
  assert.equal(res.card.quantity, 3);
  const bad = await call(cookie, 'PATCH', `/api/owned-cards/${a.id}`, { language: 'x' });
  assert.equal(bad.status, 400);
});

test('filters, paging and deleting work, and one user never sees another user', async () => {
  const ann = await signIn({ sub: '4', email: 'd@test', name: 'Di' });
  await add(ann);
  await add(ann, {
    card: { ...card, id: 'base1-5', name: 'Blastoise', setId: 'b2', setName: 'Other' },
  });
  const found = await (await call(ann, 'GET', '/api/owned-cards?text=blast')).json();
  assert.deepEqual(
    found.items.map((c: { cardName: string }) => c.cardName),
    ['Blastoise'],
  );
  const page = await (await call(ann, 'GET', '/api/owned-cards?limit=1&sort=name')).json();
  assert.equal(page.hasMore, true);
  const sets = await (await call(ann, 'GET', '/api/owned-cards/sets')).json();
  assert.deepEqual(
    sets,
    [
      { id: 'base1', name: 'Base Set' },
      { id: 'b2', name: 'Other' },
    ].sort((x, y) => x.name.localeCompare(y.name)),
  );

  const other = await signIn({ sub: '5', email: 'e@test', name: 'Ed' });
  assert.equal((await call(other, 'DELETE', `/api/owned-cards/${found.items[0].id}`)).status, 404);
  assert.equal((await call(ann, 'DELETE', `/api/owned-cards/${found.items[0].id}`)).status, 204);
});

test('writes from another origin are refused', async () => {
  const cookie = await signIn({ sub: '6', email: 'f@test', name: 'Flo' });
  const res = await fetch(`${base}/api/owned-cards`, {
    method: 'POST',
    headers: { cookie, origin: 'https://evil.test' },
  });
  assert.equal(res.status, 403);
});

test('signing out, and Garmr signing the user out, end the session', async () => {
  const cookie = await signIn({ sub: '7', email: 'g@test', name: 'Gus' });
  await call(cookie, 'POST', '/auth/logout');
  assert.equal((await call(cookie, 'GET', '/api/session')).status, 401);

  const again = await signIn({ sub: '7', email: 'g@test', name: 'Gus' });
  const basic = (secret: string) => `Basic ${Buffer.from(`cid:${secret}`).toString('base64')}`;
  const notice = (secret: string) =>
    fetch(`${base}/auth/garmr-logout`, {
      method: 'POST',
      headers: {
        authorization: basic(secret),
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: 'sub=7',
    });
  assert.equal((await notice('wrong')).status, 401);
  assert.equal((await call(again, 'GET', '/api/session')).status, 200);
  assert.equal((await notice('sec')).status, 204);
  assert.equal((await call(again, 'GET', '/api/session')).status, 401);
});

test('collections: a default one exists, names are unique, only others can be deleted', async () => {
  const cookie = await signIn({ sub: '8', email: 'h@test', name: 'Hal' });
  const first = await (await call(cookie, 'GET', '/api/collections')).json();
  assert.deepEqual(
    first.map((c: { name: string; isDefault: boolean }) => [c.name, c.isDefault]),
    [['default', true]],
  );
  const trades = await (
    await call(cookie, 'POST', '/api/collections', { name: ' Trades ' })
  ).json();
  assert.equal(trades.name, 'Trades');
  assert.equal((await call(cookie, 'POST', '/api/collections', { name: 'trades' })).status, 409);
  assert.equal((await call(cookie, 'POST', '/api/collections', { name: '  ' })).status, 400);
  const renamed = await call(cookie, 'PATCH', `/api/collections/${trades.id}`, { name: 'Swaps' });
  assert.equal((await renamed.json()).name, 'Swaps');
  assert.equal((await call(cookie, 'DELETE', `/api/collections/${first[0].id}`)).status, 422);

  const other = await signIn({ sub: '9', email: 'i@test', name: 'Ivy' });
  assert.equal(
    (await call(other, 'PATCH', `/api/collections/${trades.id}`, { name: 'x' })).status,
    404,
  );
  assert.equal((await call(other, 'DELETE', `/api/collections/${trades.id}`)).status, 404);
  assert.equal((await add(other, { collectionId: trades.id })).status, 404);

  await add(cookie, { collectionId: trades.id });
  assert.equal((await call(cookie, 'DELETE', `/api/collections/${trades.id}`)).status, 204);
  const rest = await (await call(cookie, 'GET', '/api/owned-cards/summary')).json();
  assert.deepEqual(rest, { entries: 0, copies: 0 });
});

test('cards are kept per collection and moving one merges with its twin', async () => {
  const cookie = await signIn({ sub: '20', email: 'j@test', name: 'Jo' });
  const box = await (await call(cookie, 'POST', '/api/collections', { name: 'Box' })).json();
  const inDefault = await (await add(cookie, { quantity: 2 })).json();
  const inBox = await (await add(cookie, { quantity: 1, collectionId: box.id })).json();
  assert.notEqual(inDefault.id, inBox.id);
  const summary = (q: string) =>
    call(cookie, 'GET', `/api/owned-cards/summary${q}`).then((r) => r.json());
  assert.deepEqual(await summary(''), { entries: 1, copies: 2 });
  assert.deepEqual(await summary(`?collectionId=${box.id}`), { entries: 1, copies: 1 });

  const moved = await (
    await call(cookie, 'PATCH', `/api/owned-cards/${inDefault.id}`, { collectionId: box.id })
  ).json();
  assert.equal(moved.merged, true);
  assert.equal(moved.card.quantity, 3);
  assert.deepEqual(await summary(''), { entries: 0, copies: 0 });

  const alone = await (
    await add(cookie, { card: { ...card, id: 'base1-6', name: 'Zapdos' } })
  ).json();
  const plain = await (
    await call(cookie, 'PATCH', `/api/owned-cards/${alone.id}`, { collectionId: box.id })
  ).json();
  assert.deepEqual([plain.merged, plain.card.collectionId], [false, box.id]);
  assert.equal(
    (await call(cookie, 'PATCH', `/api/owned-cards/${alone.id}`, { collectionId: 'nope' })).status,
    404,
  );
});

test('manual order: a card is placed after another, and survives paging', async () => {
  const cookie = await signIn({ sub: '21', email: 'k@test', name: 'Kai' });
  const ids: string[] = [];
  for (const name of ['A', 'B', 'C']) {
    ids.push((await (await add(cookie, { card: { ...card, id: `x-${name}`, name } })).json()).id);
  }
  const names = async () =>
    (await (await call(cookie, 'GET', '/api/owned-cards?sort=manual')).json()).items.map(
      (c: { cardName: string }) => c.cardName,
    );
  assert.deepEqual(await names(), ['A', 'B', 'C']);
  assert.equal(
    (await call(cookie, 'PUT', `/api/owned-cards/${ids[2]}/order`, { afterId: null })).status,
    204,
  );
  assert.deepEqual(await names(), ['C', 'A', 'B']);
  await call(cookie, 'PUT', `/api/owned-cards/${ids[2]}/order`, { afterId: ids[0] });
  assert.deepEqual(await names(), ['A', 'C', 'B']);
  assert.equal(
    (await call(cookie, 'PUT', `/api/owned-cards/${ids[0]}/order`, { afterId: 'nope' })).status,
    404,
  );
  assert.equal((await call(cookie, 'PUT', `/api/owned-cards/${ids[0]}/order`, {})).status, 400);
});
