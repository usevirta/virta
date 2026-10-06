import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

// Runtime behaviour in a real browser: the built bundle runs inside sandboxed srcdoc frames.
export default defineConfig({
  test: {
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
