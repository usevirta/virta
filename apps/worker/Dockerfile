# syntax=docker/dockerfile:1
# Build context is the repository root: docker build -f apps/worker/Dockerfile .
FROM node:24-bookworm-slim AS build
RUN corepack enable
WORKDIR /repo
COPY . .
RUN --mount=type=cache,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
RUN pnpm --filter @virta/worker build
RUN pnpm --filter @virta/worker deploy --prod /out

FROM node:24-bookworm-slim
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/package.json ./package.json
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/dist ./dist
RUN node node_modules/playwright/cli.js install --with-deps chromium
# Runtime flags for standalone Docker (seccomp and shm are host settings):
# docker run --security-opt seccomp=apps/worker/chromium-seccomp.json --shm-size=1g IMAGE
COPY apps/worker/chromium-seccomp.json /app/chromium-seccomp.json
USER node
EXPOSE 3004
CMD ["node", "dist/main.mjs"]
