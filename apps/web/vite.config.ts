import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      // y-monaco imports `monaco-editor/esm/vs/...` by file path; the package's exports map
      // publishes the same files as `monaco-editor/...`.
      { find: /^monaco-editor\/esm\/vs\/(.*)$/, replacement: "monaco-editor/$1" },
    ],
  },
  // The code editor's dependencies load through a dynamic import; listing them lets the dev
  // server bundle them at startup instead of reloading the page when the editor first opens.
  optimizeDeps: {
    include: [
      "monaco-editor",
      "y-monaco",
      "y-protocols/awareness",
      "prettier/standalone",
      "prettier/plugins/babel",
      "prettier/plugins/estree",
      "prettier/plugins/html",
      "prettier/plugins/postcss",
      "fast-diff",
      "parse5",
    ],
  },
  worker: { format: "es" },
  server: { port: 5180 },
});
