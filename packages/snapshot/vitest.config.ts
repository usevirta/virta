import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "snapshot",
    include: ["src/**/*.test.ts"],
    exclude: ["src/**/*.browser.test.ts"],
  },
});
