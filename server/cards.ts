import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { transaction } from './db.ts';

// Mirrors src/app/collection/owned-card.model.ts (the server cannot import the Angular code).
const CONDITIONS = [
  'near_mint',
  'lightly_played',
  'moderately_played',
  'heavily_played',
  'damaged',
];
const FINISHES = ['normal', 'holo', 'reverse_holo', 'other'];
const LANGUAGE = /^[a-z]{2}(-[a-z]{2})?$/;
export const MAX_QUANTITY = 9999;

export type CardsErrorCode =
  'bad-request' | 'quantity-limit' | 'not-found' | 'name-taken' | 'default-collection';
export class CardsError extends Error {
  readonly code: CardsErrorCode;
  constructor(code: CardsErrorCode) {
    super(code);
    this.code = code;
  }
}

type Row = Record<string, string | number | null>;

function toCard(row: Row) {
  return {
    id: row['id'],
    collectionId: row['collection_id'],
    cardId: row['card_id'],
    language: row['language'],
    condition: row['condition'],
    finish: row['finish'],
    quantity: row['quantity'],
    cardName: row['card_name'],
    cardNumber: row['card_number'],
    rarity: row['rarity'],
    setId: row['set_id'],
    setName: row['set_name'],
    imageBase: row['image_url'],
    updatedAt: row['updated_at'],
  };
}

/** The user's default Collection, created on first use (it always exists and cannot be deleted). */
export function defaultCollectionId(db: DatabaseSync, sub: string): string {
  const found = db
    .prepare('select id from collections where user_sub = ? and is_default = 1')
    .get(sub) as { id: string } | undefined;
  if (found) return found.id;
  const id = randomUUID();
  db.prepare(
    "insert into collections (id, user_sub, name, is_default) values (?, ?, 'default', 1)",
  ).run(id, sub);
  return id;
}

/** The Collection a request means: the given id if it is the user's, else the default. */
function collectionOf(db: DatabaseSync, sub: string, id: string | null | undefined): string {
  if (id == null || id === '') return defaultCollectionId(db, sub);
  const found = db
    .prepare('select id from collections where id = ? and user_sub = ?')
    .get(id, sub) as { id: string } | undefined;
  if (!found) throw new CardsError('not-found');
  return found.id;
}

const nextPosition = (db: DatabaseSync, collection: string): number =>
  Number(
    (
      db
        .prepare(
          'select coalesce(max(position), -1) + 1 as p from owned_cards where collection_id = ?',
        )
        .get(collection) as { p: number }
    ).p,
  );

const isText = (v: unknown, max = 200): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max;
const isQuantity = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_QUANTITY;
const optionalText = (v: unknown): string | null => {
  if (v == null) return null;
  if (!isText(v, 500)) throw new CardsError('bad-request');
  return v;
};

export function addCard(db: DatabaseSync, sub: string, body: Record<string, unknown>) {
  const card = body['card'] as Record<string, unknown> | undefined;
  const { language, condition, finish, quantity } = body;
  if (
    !card ||
    !isText(card['id']) ||
    !isText(card['name']) ||
    !isText(card['setId']) ||
    !isText(card['setName']) ||
    typeof language !== 'string' ||
    !LANGUAGE.test(language) ||
    !CONDITIONS.includes(condition as string) ||
    !FINISHES.includes(finish as string) ||
    !isQuantity(quantity)
  ) {
    throw new CardsError('bad-request');
  }
  if (body['collectionId'] !== undefined && !isText(body['collectionId']))
    throw new CardsError('bad-request');
  const snapshot = [
    card['name'],
    optionalText(card['number']),
    optionalText(card['rarity']),
    card['setId'],
    card['setName'],
    optionalText(card['imageBase']),
  ];
  return transaction(db, () => {
    const collection = collectionOf(db, sub, body['collectionId'] as string | undefined);
    const key = [collection, card['id'], language, condition, finish];
    const found = db
      .prepare(
        'select id, quantity from owned_cards where collection_id = ? and card_id = ? and language = ? and condition = ? and finish = ?',
      )
      .get(...(key as string[])) as { id: string; quantity: number } | undefined;
    const id = found?.id ?? randomUUID();
    if (found) {
      if (found.quantity + quantity > MAX_QUANTITY) throw new CardsError('quantity-limit');
      db.prepare(
        `update owned_cards set quantity = ?, card_name = ?, card_number = ?, rarity = ?, set_id = ?, set_name = ?,
           image_url = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?`,
      ).run(found.quantity + quantity, ...(snapshot as string[]), id);
    } else {
      db.prepare(
        `insert into owned_cards (id, user_sub, collection_id, position, card_id, language, condition,
           finish, quantity, card_name, card_number, rarity, set_id, set_name, image_url)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        sub,
        collection,
        nextPosition(db, collection),
        ...(key.slice(1) as string[]),
        quantity,
        ...(snapshot as string[]),
      );
    }
    return toCard(db.prepare('select * from owned_cards where id = ?').get(id) as Row);
  });
}

const ORDER: Record<string, string> = {
  updated: 'updated_at desc',
  name: 'card_name collate nocase, set_name collate nocase, card_number',
  set: 'set_name collate nocase, card_number, card_name collate nocase',
  quantity: 'quantity desc, card_name collate nocase',
  manual: 'position',
};

/** The WHERE clause for a Collection query; always restricted to the user's own rows. */
function filters(
  db: DatabaseSync,
  sub: string,
  q: URLSearchParams,
): { where: string; args: string[] } {
  let where = 'collection_id = ?';
  const args = [collectionOf(db, sub, q.get('collectionId'))];
  const text = (q.get('text') ?? '').trim();
  if (text) {
    where += " and card_name like ? escape '\\'";
    args.push(`%${text.replace(/[\\%_]/g, '\\$&')}%`);
  }
  for (const [param, column] of [
    ['setId', 'set_id'],
    ['condition', 'condition'],
    ['language', 'language'],
    ['finish', 'finish'],
    ['rarity', 'rarity'],
  ] as const) {
    const value = q.get(param);
    if (value) {
      where += ` and ${column} = ?`;
      args.push(value);
    }
  }
  return { where, args };
}

export function listCards(db: DatabaseSync, sub: string, q: URLSearchParams) {
  const { where, args } = filters(db, sub, q);
  const limit = Math.min(Math.max(Number(q.get('limit') ?? 30) || 30, 1), 100);
  const offset = Math.max(Number(q.get('offset') ?? 0) || 0, 0);
  const order = ORDER[q.get('sort') ?? 'updated'] ?? ORDER['updated'];
  // One extra row tells whether another page exists without a count query.
  const rows = db
    .prepare(`select * from owned_cards where ${where} order by ${order}, id limit ? offset ?`)
    .all(...args, limit + 1, offset) as Row[];
  return { items: rows.slice(0, limit).map(toCard), hasMore: rows.length > limit };
}

export function summarizeCards(db: DatabaseSync, sub: string, q: URLSearchParams) {
  const { where, args } = filters(db, sub, q);
  const row = db
    .prepare(
      `select count(*) as entries, coalesce(sum(quantity), 0) as copies from owned_cards where ${where}`,
    )
    .get(...args) as { entries: number; copies: number };
  return { entries: Number(row.entries), copies: Number(row.copies) };
}

export function listSets(db: DatabaseSync, sub: string, q: URLSearchParams) {
  return db
    .prepare(
      'select distinct set_id as id, set_name as name from owned_cards where collection_id = ? order by set_name collate nocase',
    )
    .all(collectionOf(db, sub, q.get('collectionId')));
}

export function listRarities(db: DatabaseSync, sub: string, q: URLSearchParams): string[] {
  return db
    .prepare(
      'select distinct rarity from owned_cards where collection_id = ? and rarity is not null order by rarity collate nocase',
    )
    .all(collectionOf(db, sub, q.get('collectionId')))
    .map((r) => r['rarity'] as string);
}

export function updateCard(
  db: DatabaseSync,
  sub: string,
  id: string,
  body: Record<string, unknown>,
) {
  const { quantity, condition, language, collectionId } = body;
  if (
    (collectionId !== undefined && !isText(collectionId)) ||
    (quantity !== undefined && !isQuantity(quantity)) ||
    (condition !== undefined && !CONDITIONS.includes(condition as string)) ||
    (language !== undefined && (typeof language !== 'string' || !LANGUAGE.test(language)))
  ) {
    throw new CardsError('bad-request');
  }
  return transaction(db, () => {
    const row = db
      .prepare('select * from owned_cards where id = ? and user_sub = ?')
      .get(id, sub) as Row | undefined;
    if (!row) throw new CardsError('not-found');
    const next = (quantity as number | undefined) ?? (row['quantity'] as number);
    const touch = "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
    const nextCondition = (condition as string | undefined) ?? (row['condition'] as string);
    const nextLanguage = (language as string | undefined) ?? (row['language'] as string);
    const nextCollection =
      collectionId === undefined
        ? (row['collection_id'] as string)
        : collectionOf(db, sub, collectionId as string);
    const moved = nextCollection !== row['collection_id'];
    const twin =
      moved || nextCondition !== row['condition'] || nextLanguage !== row['language']
        ? (db
            .prepare(
              'select * from owned_cards where collection_id = ? and card_id = ? and language = ? and finish = ? and condition = ?',
            )
            .get(nextCollection, row['card_id'], nextLanguage, row['finish'], nextCondition) as
            Row | undefined)
        : undefined;
    if (twin) {
      // The target Collection, Condition and Language already hold this card and Finish: add the copies there.
      const total = (twin['quantity'] as number) + next;
      if (total > MAX_QUANTITY) throw new CardsError('quantity-limit');
      db.prepare(`update owned_cards set quantity = ?, ${touch} where id = ?`).run(
        total,
        twin['id'],
      );
      db.prepare('delete from owned_cards where id = ?').run(id);
      const merged = db.prepare('select * from owned_cards where id = ?').get(twin['id']) as Row;
      return { card: toCard(merged), merged: true };
    }
    db.prepare(
      `update owned_cards set quantity = ?, condition = ?, language = ?, collection_id = ?, position = ?, ${touch} where id = ?`,
    ).run(
      next,
      nextCondition,
      nextLanguage,
      nextCollection,
      moved ? nextPosition(db, nextCollection) : (row['position'] as number),
      id,
    );
    return {
      card: toCard(db.prepare('select * from owned_cards where id = ?').get(id) as Row),
      merged: false,
    };
  });
}

export function removeCard(db: DatabaseSync, sub: string, id: string): void {
  const { changes } = db
    .prepare('delete from owned_cards where id = ? and user_sub = ?')
    .run(id, sub);
  if (!changes) throw new CardsError('not-found');
}

/** Puts an Owned card right after `afterId` in its Collection's manual order (null = first). */
export function reorderCard(
  db: DatabaseSync,
  sub: string,
  id: string,
  body: Record<string, unknown>,
): void {
  const after = body['afterId'];
  if (after !== null && !isText(after)) throw new CardsError('bad-request');
  transaction(db, () => {
    const row = db
      .prepare('select collection_id from owned_cards where id = ? and user_sub = ?')
      .get(id, sub) as { collection_id: string } | undefined;
    if (!row) throw new CardsError('not-found');
    const ids = (
      db
        .prepare('select id from owned_cards where collection_id = ? order by position, id')
        .all(row.collection_id) as { id: string }[]
    )
      .map((r) => r.id)
      .filter((other) => other !== id);
    const at = after === null ? 0 : ids.indexOf(after as string) + 1;
    if (after !== null && at === 0) throw new CardsError('not-found');
    ids.splice(at, 0, id);
    // shortcut: rewrites every position of the Collection; fine for thousands of rows, use gaps beyond.
    const set = db.prepare('update owned_cards set position = ? where id = ?');
    ids.forEach((other, position) => set.run(position, other));
  });
}
