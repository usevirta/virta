import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "integration/**/*.integration.test.ts",
      "apps/*/src/**/*.integration.test.ts",
      "packages/export/src/**/*.integration.test.ts",
    ],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    // Services under test sign asset URLs with the published development key unless a test sets one.
    env: { VIRTA_DEV_SIGNING_KEY: "1" },
  },
});
