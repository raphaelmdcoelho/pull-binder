# Pull Binder

Mobile-first PWA for managing your physical Pokémon TCG cards. Vocabulary: [GLOSSARY.md](GLOSSARY.md). Plan and milestones: [docs/implementation-plan.md](docs/implementation-plan.md).

Status: M0 (tooling), M1 (shell, i18n, UI shims) and M2 (auth, database schema) and M3 (catalog search) and M4 (add Owned cards) and M5 (browse, filter, sort, edit, remove) are done. M6 (installable PWA, offline read-only Collection) and M7 (release pipeline) are done.

## Develop

Node 26 (`nvm use`) and npm.

```sh
npm ci
npm start            # http://localhost:4200
npm run lint
npm test -- --watch=false
npm run format:check
npm run build        # dist/pull-binder/browser (production, with the service worker)
npm run icons        # re-render the PWA icons from assets/icons/*.svg
npm run e2e          # Playwright smoke test against the production build (build first)
npm run test:server  # type-check and test the Node server (SQLite, Garmr faked)
```

To try the service worker locally, serve the build: `npx http-server dist/pull-binder/browser -p 8080 -c-1`.

## Release and deploy

The app runs on the owner's VPS as one Docker image: a small Node server (`server/`) that serves the Angular build, signs users in through [Garmr](https://github.com/raphaelmdcoelho/garmr) (OIDC) and keeps the Collection in SQLite. Why and how: [ADR 0004](docs/adr/0004-self-host-on-the-vps.md); one-time VPS setup: [docs/vps-setup.md](docs/vps-setup.md).

Work happens on a feature branch and reaches `main` through a pull request (squash merge, the PR title is a Conventional Commit). A merge to `main` runs `.github/workflows/release.yml`:

1. `release`: semantic-release reads the commits since the last tag. `feat` is a minor, `fix` a patch, `!` or `BREAKING CHANGE` a major; `docs`, `chore`, `ci`, `test`, `refactor` release nothing. If nothing is releasable the workflow ends here: no tag and **no deploy**. Otherwise it creates the tag `vX.Y.Z` and the GitHub Release.
2. `deploy`: builds the image for the tag (version shown on the Account page), pushes it to ghcr.io and restarts the container on the VPS over SSH.

Pull requests run `ci.yml` (Commitlint; lint, format, unit tests, server tests, build, Playwright smoke test, Docker build).

## Server

- `npm run test:server` type-checks `server/` and runs its tests (`node --test`, in-memory SQLite, Garmr faked).
- Configuration is four variables (see `.env.example`): the public URL, Garmr's issuer, and the Client App's id and secret from Garmr's admin screen.
- The browser only talks to its own origin (`/api`, `/auth`) and to TCGdex. The login is an HttpOnly cookie; the browser never sees a token.

## Conventions

- **Commits** follow Conventional Commits, checked by commitlint (husky `commit-msg`). Scopes: `app|i18n|ui|catalog|collection|auth|db|pwa|ci|repo|deps|docs|release`. PRs are squash-merged and the PR title is the commit that drives the release.
- **UI** comes from `@grass-ds/*`. Anything grass-ds lacks lives in `src/app/shared/ui` as a shim, tagged with the gap number, and is deleted when grass-ds ships it. Record new gaps in grass-ds as described in [CLAUDE.md](CLAUDE.md).
- **Text** goes in `public/i18n/en.json` and `pt-BR.json`, never hard-coded.
- **Releases** use semantic-release (config in `.releaserc.json`); the release and deploy workflow is `.github/workflows/release.yml`.

## Licence

MIT. Card names, images and artwork belong to their owners; this project is not affiliated with Nintendo, Creatures, GAME FREAK or The Pokémon Company.
