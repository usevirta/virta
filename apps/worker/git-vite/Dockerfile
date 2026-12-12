FROM node:24-bookworm-slim
WORKDIR /opt/builder
RUN npm install --ignore-scripts --no-audit --no-fund vite@8.3.2
COPY build.mjs ./build.mjs
USER node
