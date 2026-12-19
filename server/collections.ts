import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { CardsError, defaultCollectionId } from './cards.ts';
import { transaction } from './db.ts';

const MAX_NAME = 60;

function nameOf(body: Record<string, unknown>): string {
  const name = typeof body['name'] === 'string' ? body['name'].trim() : '';
  if (!name || name.length > MAX_NAME) throw new CardsError('bad-request');
  return name;
}

const taken = (db: DatabaseSync, sub: string, name: string, exceptId = ''): boolean =>
  !!db
    .prepare('select 1 from collections where user_sub = ? and name = ? collate nocase and id != ?')
    .get(sub, name, exceptId);

type Row = Record<string, string | number>;
const toCollection = (row: Row) => ({
  id: row['id'],
  name: row['name'],
  isDefault: row['is_default'] === 1,
  entries: Number(row['entries'] ?? 0),
});

export function listCollections(db: DatabaseSync, sub: string) {
  defaultCollectionId(db, sub);
  return (
    db
      .prepare(
        `select c.id, c.name, c.is_default, count(o.id) as entries
         from collections c left join owned_cards o on o.collection_id = c.id
         where c.user_sub = ? group by c.id order by c.is_default desc, c.name collate nocase`,
      )
      .all(sub) as Row[]
  ).map(toCollection);
}

export function createCollection(db: DatabaseSync, sub: string, body: Record<string, unknown>) {
  const name = nameOf(body);
  return transaction(db, () => {
    if (taken(db, sub, name)) throw new CardsError('name-taken');
    const id = randomUUID();
    db.prepare('insert into collections (id, user_sub, name) values (?, ?, ?)').run(id, sub, name);
    return toCollection({ id, name, is_default: 0 });
  });
}

export function renameCollection(
  db: DatabaseSync,
  sub: string,
  id: string,
  body: Record<string, unknown>,
) {
  const name = nameOf(body);
  return transaction(db, () => {
    const row = db
      .prepare('select * from collections where id = ? and user_sub = ?')
      .get(id, sub) as Row | undefined;
    if (!row) throw new CardsError('not-found');
    if (taken(db, sub, name, id)) throw new CardsError('name-taken');
    db.prepare('update collections set name = ? where id = ?').run(name, id);
    return toCollection({ ...row, name });
  });
}

/** Deletes the Collection and every Owned card in it. The default one cannot be deleted. */
export function deleteCollection(db: DatabaseSync, sub: string, id: string): void {
  const row = db
    .prepare('select is_default from collections where id = ? and user_sub = ?')
    .get(id, sub) as { is_default: number } | undefined;
  if (!row) throw new CardsError('not-found');
  if (row.is_default) throw new CardsError('default-collection');
  db.prepare('delete from collections where id = ?').run(id);
}
