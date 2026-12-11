import { defineConfig } from "vite";

// The snapshot engine (replay, forceState rules, recorder) ships as a second classic script that
// frames load only when they replay or record a snapshot (src/engine-api.ts). Built next to the
// runtime; render-origin serves it (SNAPSHOT_ENGINE_PATH defaults to packages/runtime/dist/snapshot.js).
export default defineConfig({
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: false,
    lib: {
      entry: "src/engine.ts",
      formats: ["iife"],
      name: "VirtaSnapshotEngine",
      fileName: () => "snapshot.js",
    },
  },
});
