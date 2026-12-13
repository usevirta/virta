# Virta launch site

Run these commands from the monorepo root with the workspace dependencies installed.

```sh
pnpm --filter @virta/site dev
pnpm --filter @virta/site build
pnpm --filter @virta/site preview
pnpm --filter @virta/site test
```

Upload the contents of `apps/site/dist` to a static host with directory indexes. Each route has its own HTML file. The site needs no SPA fallback or API service. The standalone Caddy image keeps the marketing domain separate from the editor proxy.

```sh
docker build -f apps/site/Dockerfile -t virta-site .
docker run --rm -p 127.0.0.1:8080:80 virta-site
```

Set the public origins in `src/config.ts` before launch. The overview lives in `src/Home.tsx`. Add guides to the list in `src/Docs.tsx`. It drives sidebar navigation, static output and the sitemap. The prerenderer reads the MCP registry, editor shortcut data and English catalog at build time. Keep the checkout complete when building. Only the small browser module in `src/client.ts` activates controls and motion.
