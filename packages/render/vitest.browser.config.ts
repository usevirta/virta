import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

// The same tests as the Node project, run in a real browser: the package must behave identically.
export default defineConfig({
  test: {
    // Shared CI runners are slow: a timing-bound browser test gets one retry there.
    ...(process.env["CI"] ? { retry: 1 } : {}),
    name: "render-browser",
    include: ["src/**/*.test.ts"],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
    },
  },
});
