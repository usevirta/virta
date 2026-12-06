import { playwright } from "@vitest/browser-playwright";
import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config.ts";
import type { BrowserCommand } from "vitest/node";

/**
 * Requests to watched hosts, per browser context (a new one per run and browser instance),
 * answered locally so they never leave the machine.
 */
const watched = new WeakMap<object, Map<string, string[]>>();

/** Starts recording requests from any frame of the page to `host`, dropping earlier ones. */
const watchHost: BrowserCommand<[host: string]> = async ({ context }, host) => {
  let hosts = watched.get(context);
  if (!hosts) {
    hosts = new Map();
    watched.set(context, hosts);
  }
  const recorded = hosts.get(host);
  if (recorded) {
    recorded.length = 0;
    return;
  }
  const urls: string[] = [];
  hosts.set(host, urls);
  await context.route(
    (url) => url.host === host,
    (route) => {
      urls.push(route.request().url());
      return route.fulfill({ status: 200, contentType: "text/plain", body: "" });
    },
  );
};

const requestsTo: BrowserCommand<[host: string]> = ({ context }, host) => [
  ...(watched.get(context)?.get(host) ?? []),
];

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
        commands: { watchHost, requestsTo },
      },
    },
  }),
);
