import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { createApp } from './app.ts';
import { backupDaily } from './backup.ts';
import { openDb } from './db.ts';
import { createOidc } from './oidc.ts';

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} (see .env.example)`);
  return value;
}

const baseUrl = env('PULLBINDER_BASE_URL').replace(/\/$/, '');
const clientId = env('GARMR_CLIENT_ID');
const clientSecret = env('GARMR_CLIENT_SECRET');
const dataDir = process.env['DATA_DIR'] ?? '/data';
mkdirSync(dataDir, { recursive: true });

const db = openDb(join(dataDir, 'pull-binder.sqlite'));
const handler = createApp({
  db,
  oidc: createOidc({
    issuer: env('GARMR_ISSUER'),
    clientId,
    clientSecret,
    redirectUri: `${baseUrl}/auth/callback`,
  }),
  baseUrl,
  clientId,
  clientSecret,
  staticDir: resolve(process.env['STATIC_DIR'] ?? 'dist/pull-binder/browser'),
});

const port = Number(process.env['PORT'] ?? 3000);
createServer(handler).listen(port, () => console.log(`pull-binder listening on :${port}`));

// Copies land in BACKUP_DIR (a mounted folder); copy them off the machine yourself.
const backupDir = process.env['BACKUP_DIR'];
if (backupDir) {
  const run = () => {
    try {
      backupDaily(db, backupDir);
    } catch (error) {
      console.error('Backup failed', error);
    }
  };
  run();
  setInterval(run, 6 * 3600 * 1000).unref();
}
