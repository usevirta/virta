import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/main.ts"],
  platform: "node",
  target: "node24",
  clean: true,
  dts: false,
  deps: { alwaysBundle: [/^@virta\//] },
});
