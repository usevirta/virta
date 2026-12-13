import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import type * as Renderer from "./src/render.tsx";

export default defineConfig(({ isPreview }) => ({
  appType: isPreview ? "mpa" : "spa",
  plugins: [
    react(),
    {
      name: "site-pages",
      apply: "serve",
      async transformIndexHtml(template, context) {
        if (!context.server) return template;
        const { pages, renderPage } = (await context.server.ssrLoadModule(
          "/src/render.tsx",
        )) as typeof Renderer;
        const path = context.originalUrl?.split("?")[0]?.replace(/\/?$/, "/");
        const page = pages.find((item) => item.path === path);
        return page ? renderPage(page, template) : "Page not found";
      },
    },
  ],
}));
