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

export type CardsErrorCode = 'bad-request' | 'quantity-limit' | 'not-found';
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
  const snapshot = [
    card['name'],
    optionalText(card['number']),
    optionalText(card['rarity']),
    card['setId'],
    card['setName'],
    optionalText(card['imageBase']),
  ];
  const key = [sub, card['id'], language, condition, finish];
  return transaction(db, () => {
    const found = db
      .prepare(
        'select id, quantity from owned_cards where user_sub = ? and card_id = ? and language = ? and condition = ? and finish = ?',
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
        `insert into owned_cards (id, user_sub, card_id, language, condition, finish, quantity,
           card_name, card_number, rarity, set_id, set_name, image_url) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, ...(key as string[]), quantity, ...(snapshot as string[]));
    }
    return toCard(db.prepare('select * from owned_cards where id = ?').get(id) as Row);
  });
}

const ORDER: Record<string, string> = {
  updated: 'updated_at desc',
  name: 'card_name collate nocase, set_name collate nocase, card_number',
  set: 'set_name collate nocase, card_number, card_name collate nocase',
  quantity: 'quantity desc, card_name collate nocase',
};

/** The WHERE clause for a Collection query; always restricted to the user's own rows. */
function filters(sub: string, q: URLSearchParams): { where: string; args: string[] } {
  let where = 'user_sub = ?';
  const args = [sub];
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
  const { where, args } = filters(sub, q);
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
  const { where, args } = filters(sub, q);
  const row = db
    .prepare(
      `select count(*) as entries, coalesce(sum(quantity), 0) as copies from owned_cards where ${where}`,
    )
    .get(...args) as { entries: number; copies: number };
  return { entries: Number(row.entries), copies: Number(row.copies) };
}

export function listSets(db: DatabaseSync, sub: string) {
  return db
    .prepare(
      'select distinct set_id as id, set_name as name from owned_cards where user_sub = ? order by set_name collate nocase',
    )
    .all(sub);
}

export function listRarities(db: DatabaseSync, sub: string): string[] {
  return db
    .prepare(
      'select distinct rarity from owned_cards where user_sub = ? and rarity is not null order by rarity collate nocase',
    )
    .all(sub)
    .map((r) => r['rarity'] as string);
}

export function updateCard(
  db: DatabaseSync,
  sub: string,
  id: string,
  body: Record<string, unknown>,
) {
  const { quantity, condition, language } = body;
  if (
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
    const twin =
      nextCondition !== row['condition'] || nextLanguage !== row['language']
        ? (db
            .prepare(
              'select * from owned_cards where user_sub = ? and card_id = ? and language = ? and finish = ? and condition = ?',
            )
            .get(sub, row['card_id'], nextLanguage, row['finish'], nextCondition) as
            Row | undefined)
        : undefined;
    if (twin) {
      // The new Condition and Language already exist for this card and Finish: add the copies there.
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
      `update owned_cards set quantity = ?, condition = ?, language = ?, ${touch} where id = ?`,
    ).run(next, nextCondition, nextLanguage, id);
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
