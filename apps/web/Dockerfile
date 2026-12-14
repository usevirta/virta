# syntax=docker/dockerfile:1
# Build context is the repository root: docker build -f apps/web/Dockerfile .
FROM node:24-alpine AS build
RUN corepack enable
WORKDIR /repo
COPY . .
RUN --mount=type=cache,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
# The proxy service mounts the API under /api on the same origin as the web app
ENV VITE_API_URL=/api
# and the collab WebSocket under /collab, resolved against the page origin at runtime
ENV VITE_COLLAB_URL=/collab
# Frames load the runtime and assets from the render origin, a separate origin by design
ARG VITE_RENDER_ORIGIN_URL=http://localhost:3105
ENV VITE_RENDER_ORIGIN_URL=$VITE_RENDER_ORIGIN_URL
# Public MCP server URL shown in "MCP access": the same value as the services' MCP_URL
ARG VITE_MCP_URL=http://localhost:3103
ENV VITE_MCP_URL=$VITE_MCP_URL
RUN pnpm --filter @virta/web build
# Use the same public render origin for the app bundle and nginx's frame policy.
RUN APP_CSP="$(node --import tsx scripts/print-app-csp.ts)" && \
    sed "s|__APP_CSP__|$APP_CSP|g" docker/web/nginx.conf > /repo/nginx.conf && \
    ! grep -q '__APP_CSP__' /repo/nginx.conf

FROM nginx:1-alpine
COPY --from=build /repo/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
EXPOSE 80
