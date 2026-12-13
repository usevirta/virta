import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

// Runtime behaviour in a real browser: the built bundle runs inside sandboxed srcdoc frames.
export default defineConfig({
  test: {
    // Shared CI runners are slow: a timing-bound browser test gets one retry there.
    ...(process.env["CI"] ? { retry: 1 } : {}),
    name: "runtime-browser",
    include: ["src/**/*.browser.test.ts"],
    globalSetup: ["./src/test/bundle-setup.ts"],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
    },
  },
});
