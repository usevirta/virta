import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

// Snapshots replay in sandboxed frames and headless Chromium workers: every test runs in a real browser.
export default defineConfig({
  test: {
    // Shared CI runners are slow: a timing-bound browser test gets one retry there.
    ...(process.env["CI"] ? { retry: 1 } : {}),
    name: "snapshot-browser",
    include: ["src/**/*.test.ts"],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
    },
  },
});
