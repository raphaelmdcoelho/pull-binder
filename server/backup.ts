import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

const KEEP = 14;

/** Writes today's consistent copy of the database (once a day) and drops the oldest beyond KEEP. */
export function backupDaily(db: DatabaseSync, dir: string, today = new Date()): string | null {
  mkdirSync(dir, { recursive: true });
  const file = `pull-binder-${today.toISOString().slice(0, 10)}.sqlite`;
  const existing = readdirSync(dir)
    .filter((name) => /^pull-binder-\d{4}-\d{2}-\d{2}\.sqlite$/.test(name))
    .sort();
  if (existing.includes(file)) return null;
  db.prepare('vacuum into ?').run(join(dir, file));
  for (const old of [...existing, file].slice(0, -KEEP)) rmSync(join(dir, old));
  return file;
}
