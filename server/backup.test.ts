import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { backupDaily } from './backup.ts';
import { openDb } from './db.ts';

test('writes one copy a day, readable as a database, and keeps the newest 14', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pb-backup-'));
  const db = openDb(':memory:');
  db.prepare("insert into users (sub, email, name) values ('1', 'a@test', 'Ann')").run();
  for (let day = 1; day <= 20; day++) backupDaily(db, dir, new Date(Date.UTC(2026, 0, day)));
  assert.equal(backupDaily(db, dir, new Date(Date.UTC(2026, 0, 20))), null);
  const files = readdirSync(dir).sort();
  assert.equal(files.length, 14);
  assert.equal(files[0], 'pull-binder-2026-01-07.sqlite');
  const copy = new DatabaseSync(join(dir, files[13]));
  assert.equal(copy.prepare('select count(*) as n from users').get()?.['n'], 1);
});
