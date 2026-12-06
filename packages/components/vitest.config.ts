import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "components",
    include: ["src/**/*.test.ts"],
    exclude: ["src/**/*.browser.test.ts"],
  },
});
