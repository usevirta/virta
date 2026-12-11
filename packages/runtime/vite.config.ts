import { defineConfig } from "vite";

// The runtime ships as one minified classic script. The output path is what render-origin serves
// (RUNTIME_BUNDLE_PATH defaults to packages/runtime/dist/index.js; the Dockerfile copies it).
// The snapshot engine (vite.engine.config.ts) writes dist/snapshot.js next to it: neither build
// empties dist, so one never deletes the other's file (both overwrite only their own).
export default defineConfig({
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: false,
    lib: {
      entry: "src/index.ts",
      formats: ["iife"],
      name: "VirtaRuntime",
      fileName: () => "index.js",
    },
  },
});
