import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";
import type { ExportFiles } from "./src/test/setup";

const types: Record<string, string> = {
  html: "text/html",
  js: "text/javascript",
  css: "text/css",
  svg: "image/svg+xml",
};
export default defineConfig({
  test: {
    // Shared CI runners are slow: a timing-bound browser test gets one retry there.
    ...(process.env["CI"] ? { retry: 1 } : {}),
    name: "export-browser",
    include: ["src/**/*.browser.test.ts"],
    globalSetup: ["./src/test/setup.ts"],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
      commands: {
        async serveExport({ page, project }) {
          const files: ExportFiles = project.getProvidedContext().exportFiles;
          await page.route("**/__export__/**", (route) => {
            const path = new URL(route.request().url()).pathname.slice("/__export__/".length);
            const body = files[path];
            if (typeof body !== "string") return route.fulfill({ status: 404 });
            return route.fulfill({ body, contentType: types[path.split(".").at(-1)!] });
          });
        },
      },
    },
  },
});
