# VPS setup (one time)

The VPS already runs Caddy ([rabb-reverse-proxy](https://github.com/raphaelmdcoelho/rabb-reverse-proxy)) and Garmr. This adds pull-binder next to them. Replace `rabb.com.br` with your domain.

1. **DNS**: an `A` record for `pullbinder.rabb.com.br` pointing at the VPS.
2. **Register the Client App in Garmr** (`https://auth.rabb.com.br/admin/clients`):
   - Redirect URL: `https://pullbinder.rabb.com.br/auth/callback`
   - Login URL: `https://pullbinder.rabb.com.br/auth/login`
   - Logout URL: `https://pullbinder.rabb.com.br/auth/garmr-logout`
   - Copy the client id and secret (shown once), then grant yourself Access to the app.
3. **Folder and secrets on the VPS**:
   ```sh
   mkdir -p /opt/pull-binder && cd /opt/pull-binder
   cp .env.example .env   # or create it by hand: see .env.example in this repo; fill the four values
   chmod 600 .env
   mkdir -p backups && chown 1000:1000 backups   # the container runs as uid 1000 (node)
   ```
4. **Proxy** (in `rabb-reverse-proxy`): add `PULLBINDER_DOMAIN=pullbinder.rabb.com.br` to `.env` there and to its `.env.example`, add `sites/pullbinder.caddy`, push to `main` (its Deploy workflow reloads Caddy):
   ```
   {$PULLBINDER_DOMAIN} {
   	encode zstd gzip
   	reverse_proxy pull-binder:3000
   }
   ```
5. **GitHub** (this repo): secrets `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS`, `VPS_USER`, `VPS_HOST`, `VPS_PORT` (the same ones the other apps use) and the variable `APP_URL=https://pullbinder.rabb.com.br`. Delete the old Cloudflare and Supabase secrets, variables and the `production-db` environment.
6. **Image visibility**: the first release creates the package `ghcr.io/raphaelmdcoelho/pull-binder`, private by default. Make it public (Package settings), or run `docker login ghcr.io` on the VPS with a token that has `read:packages`.
7. **Backups**: the app writes a daily copy of the database to `/opt/pull-binder/backups` (14 kept). Copy them off the machine yourself.

Merge to `main` with a releasable commit (`feat`, `fix`) and the Release workflow does the rest. `workflow_dispatch` with `redeploy` redeploys the latest tag.

## Run it locally

```sh
npm run build
PULLBINDER_BASE_URL=http://localhost:3000 GARMR_ISSUER=https://auth.rabb.com.br/oidc \
GARMR_CLIENT_ID=... GARMR_CLIENT_SECRET=... DATA_DIR=./.data BACKUP_DIR= npm run start:server
```

Register `http://localhost:3000/auth/callback` as an extra redirect URL in Garmr first. For UI work, `npm start` serves Angular on :4200 but `/api` and `/auth` need the server, so use the command above instead.
