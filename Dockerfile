# One image: the built Angular app plus the small Node server that serves it, signs users in through
# Garmr and stores the Collection in SQLite. The shared Caddy (rabb-reverse-proxy) reaches it as "pull-binder".
FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY server/package.json server/
RUN npm ci --ignore-scripts
COPY . .
ARG APP_VERSION=0.0.0
ARG APP_COMMIT=
RUN node scripts/stamp-version.mjs "$APP_VERSION" "$APP_COMMIT" && npm run build

FROM node:26-slim
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data BACKUP_DIR=/backups
COPY package.json package-lock.json .npmrc ./
COPY server/package.json server/
RUN npm ci --omit=dev --workspace server --include-workspace-root=false --ignore-scripts \
  && mkdir /data /backups && chown node:node /data /backups
COPY server/*.ts server/
COPY --from=build /app/dist/pull-binder/browser dist/pull-binder/browser
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://localhost:3000/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server/main.ts"]
