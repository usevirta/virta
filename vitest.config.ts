import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      "packages/*",
      "apps/*",
      "apps/web/vitest.browser.config.ts",
      "packages/components/vitest.browser.config.ts",
      "packages/export/vitest.browser.config.ts",
      "packages/render/vitest.browser.config.ts",
      "packages/runtime/vitest.browser.config.ts",
      "packages/snapshot/vitest.browser.config.ts",
      { test: { name: "scripts", include: ["scripts/**/*.test.ts"] } },
    ],
  },
});
