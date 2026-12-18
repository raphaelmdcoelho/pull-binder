# 0004 Self-host on the VPS, sign in with Garmr

Status: accepted (2026-12-18). Supersedes the Supabase and Cloudflare Pages parts of [0001](0001-stack.md).

## Decision

- One Docker image runs on the owner's VPS: a small Node server (`server/`, no framework, TypeScript run directly by Node) that serves the built Angular app, signs users in and stores the Collection in SQLite (`node:sqlite`, a volume at `/data`). The shared Caddy in `rabb-reverse-proxy` terminates HTTPS and reaches it as `pull-binder` over the `edge` network.
- Sign-in is Garmr (OIDC authorization code with PKCE; Garmr's Client Apps are confidential, so the secret lives on the server, not in the browser). The server keeps the login in an HttpOnly cookie backed by a `sessions` table, and Garmr's logout notice (`POST /auth/garmr-logout`, HTTP Basic) ends it. A user is identified by Garmr's `sub`.
- The Collection rules that lived in the Supabase repository (adding to an existing row, merging on Condition change, the 9999 cap) now live in `server/cards.ts` and run in one SQLite transaction each. The browser keeps the `OwnedCardsRepository` port; `HttpOwnedCardsRepository` is the new adapter.
- Releases still come from semantic-release. The deploy job builds the image, pushes it to ghcr.io and restarts the container over SSH.

## Consequences

- No more email/password, Google sign-in or sign-up: the account is a Garmr User with Access to this Client App.
- Data from the old Supabase project was not migrated (there was none to keep). Supabase and Cloudflare Pages can be switched off after the first successful deploy.
- Shortcuts: SQLite is one writer on one machine (fine for a personal app, not for scale-out); ASCII-only case-insensitive card-name search; no rate limiting on the API (Garmr protects sign-in).
- Setup steps for the VPS are in [vps-setup.md](../vps-setup.md).
