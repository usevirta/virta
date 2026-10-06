import { defineConfig } from "vite";

// The runtime ships as one minified classic script. The output path is what render-origin serves
// (RUNTIME_BUNDLE_PATH defaults to packages/runtime/dist/index.js; the Dockerfile copies it).
export default defineConfig({
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
    lib: {
      entry: "src/index.ts",
      formats: ["iife"],
      name: "VirtaRuntime",
      fileName: () => "index.js",
    },
  },
});
