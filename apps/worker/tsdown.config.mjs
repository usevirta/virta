import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { main: "src/main.ts", "tailwind-worker": "src/lib/tailwind-worker.ts" },
  platform: "node",
  target: "node24",
  clean: true,
  dts: false,
  deps: { alwaysBundle: [/^@virta\//] },
});
