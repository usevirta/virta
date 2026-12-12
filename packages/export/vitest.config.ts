import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "export",
    include: ["src/**/*.test.ts"],
    exclude: ["src/**/*.browser.test.ts", "src/**/*.integration.test.ts"],
  },
});
