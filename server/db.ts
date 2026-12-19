import { DatabaseSync } from 'node:sqlite';

// Append only: each entry runs once, in order, and PRAGMA user_version records how many ran.
const MIGRATIONS = [
  `
  create table users (
    sub text primary key,
    email text not null,
    name text not null,
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
  -- Only the SHA-256 of the cookie token is stored, so a copy of the database cannot be replayed.
  create table sessions (
    token_hash text primary key,
    sub text not null references users (sub) on delete cascade,
    expires_at integer not null
  );
  create index sessions_sub_idx on sessions (sub);
  -- One row per sign-in in flight (state -> PKCE verifier, nonce, where to return to).
  create table login_attempts (
    state text primary key,
    verifier text not null,
    nonce text not null,
    return_url text not null,
    expires_at integer not null
  );
  -- Owned card: identical copies are merged into one row with a quantity (see GLOSSARY.md).
  create table owned_cards (
    id text primary key,
    user_sub text not null references users (sub) on delete cascade,
    card_id text not null,
    language text not null,
    condition text not null check (condition in
      ('near_mint', 'lightly_played', 'moderately_played', 'heavily_played', 'damaged')),
    finish text not null check (finish in ('normal', 'holo', 'reverse_holo', 'other')),
    quantity integer not null check (quantity between 1 and 9999),
    -- Snapshot of Catalog data (ADR 0003): a cache, refreshed when the Card is fetched again.
    card_name text not null,
    card_number text,
    set_id text not null,
    set_name text not null,
    image_url text,
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    unique (user_sub, card_id, language, condition, finish)
  );
  create index owned_cards_user_set_idx on owned_cards (user_sub, set_id);
  create index owned_cards_user_updated_idx on owned_cards (user_sub, updated_at desc);
  `,
  // Rarity snapshot (ADR 0003); null for cards added before this, until the backfill script runs.
  `alter table owned_cards add column rarity text;`,
  // Several named Collections per user, each with a manual order. owned_cards is rebuilt because its
  // unique key must now include the Collection (the same Owned card can live in more than one).
  `
  create table collections (
    id text primary key,
    user_sub text not null references users (sub) on delete cascade,
    name text not null,
    is_default integer not null default 0,
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
  create unique index collections_user_name_idx on collections (user_sub, name collate nocase);
  create unique index collections_user_default_idx on collections (user_sub) where is_default = 1;
  insert into collections (id, user_sub, name, is_default)
    select lower(hex(randomblob(16))), sub, 'default', 1 from users;
  create table owned_cards_new (
    id text primary key,
    user_sub text not null references users (sub) on delete cascade,
    collection_id text not null references collections (id) on delete cascade,
    position integer not null,
    card_id text not null,
    language text not null,
    condition text not null check (condition in
      ('near_mint', 'lightly_played', 'moderately_played', 'heavily_played', 'damaged')),
    finish text not null check (finish in ('normal', 'holo', 'reverse_holo', 'other')),
    quantity integer not null check (quantity between 1 and 9999),
    card_name text not null,
    card_number text,
    set_id text not null,
    set_name text not null,
    image_url text,
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    rarity text,
    unique (collection_id, card_id, language, condition, finish)
  );
  insert into owned_cards_new
    select o.id, o.user_sub, c.id,
      row_number() over (partition by o.user_sub order by o.updated_at desc, o.id) - 1,
      o.card_id, o.language, o.condition, o.finish, o.quantity, o.card_name, o.card_number,
      o.set_id, o.set_name, o.image_url, o.created_at, o.updated_at, o.rarity
    from owned_cards o join collections c on c.user_sub = o.user_sub and c.is_default = 1;
  drop table owned_cards;
  alter table owned_cards_new rename to owned_cards;
  create index owned_cards_collection_set_idx on owned_cards (collection_id, set_id);
  create index owned_cards_collection_position_idx on owned_cards (collection_id, position);
  create index owned_cards_user_idx on owned_cards (user_sub);
  `,
];

export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('pragma journal_mode = wal; pragma foreign_keys = on; pragma busy_timeout = 5000;');
  const applied = Number(db.prepare('pragma user_version').get()?.['user_version'] ?? 0);
  MIGRATIONS.slice(applied).forEach((sql, i) => {
    db.exec('begin');
    try {
      db.exec(sql);
      db.exec(`pragma user_version = ${applied + i + 1}`);
      db.exec('commit');
    } catch (error) {
      db.exec('rollback');
      throw error;
    }
  });
  return db;
}

/** Runs `work` in one transaction. */
export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('begin immediate');
  try {
    const result = work();
    db.exec('commit');
    return result;
  } catch (error) {
    db.exec('rollback');
    throw error;
  }
}
