# syntax=docker/dockerfile:1

FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run typecheck && npm run build && npm prune --omit=dev

FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    NODE_NO_WARNINGS=1 \
    DEMETER_HOST=0.0.0.0 \
    DEMETER_PORT=5232 \
    DEMETER_DATA_DIR=/data
RUN addgroup -S demeter && adduser -S demeter -G demeter \
    && mkdir -p /data && chown demeter:demeter /data
COPY --from=build --chown=demeter:demeter /app/package.json ./package.json
COPY --from=build --chown=demeter:demeter /app/node_modules ./node_modules
COPY --from=build --chown=demeter:demeter /app/server ./server
COPY --from=build --chown=demeter:demeter /app/dist ./dist
USER demeter
VOLUME ["/data"]
EXPOSE 5232
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${DEMETER_PORT:-5232}/api/health >/dev/null || exit 1
CMD ["node", "server/index.ts"]
