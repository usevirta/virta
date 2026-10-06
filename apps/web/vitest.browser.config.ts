import { playwright } from "@vitest/browser-playwright";
import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config.ts";

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      name: "web-browser",
      include: ["src/**/*.browser.test.{ts,tsx}"],
      setupFiles: ["./src/test/browser-setup.ts"],
      // Frame tests run the real runtime bundle inside sandboxed frames.
      globalSetup: ["../../packages/runtime/src/test/bundle-setup.ts"],
      browser: {
        enabled: true,
        headless: true,
        provider: playwright(),
        instances: [{ browser: "chromium" }],
      },
    },
  }),
);
