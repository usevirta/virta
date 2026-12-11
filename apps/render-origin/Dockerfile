# syntax=docker/dockerfile:1
# Build context is the repository root: docker build -f apps/render-origin/Dockerfile .
FROM node:24-alpine AS build
RUN corepack enable
WORKDIR /repo
COPY . .
RUN --mount=type=cache,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
RUN pnpm --filter @virta/render-origin build && pnpm --filter @virta/runtime build
RUN pnpm --filter @virta/render-origin deploy --prod /out

FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/package.json ./package.json
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/dist ./dist
COPY --from=build /repo/packages/runtime/dist/index.js ./runtime/index.js
COPY --from=build /repo/packages/runtime/dist/snapshot.js ./runtime/snapshot.js
ENV RUNTIME_BUNDLE_PATH=/app/runtime/index.js
ENV SNAPSHOT_ENGINE_PATH=/app/runtime/snapshot.js
USER node
EXPOSE 3005
CMD ["node", "dist/main.mjs"]
