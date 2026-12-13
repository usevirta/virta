import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

// Every test, pure and DOM, runs in a real browser too: the engine must behave identically there.
export default defineConfig({
  test: {
    // Shared CI runners are slow: a timing-bound browser test gets one retry there.
    ...(process.env["CI"] ? { retry: 1 } : {}),
    name: "components-browser",
    include: ["src/**/*.test.ts"],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
    },
  },
});
