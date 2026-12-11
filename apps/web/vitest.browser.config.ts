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

/**
 * Answers requests to `host` like a render origin: the files of `files` by path, with the CORS
 * header that lets an opaque-origin frame check their integrity; 404 for any other path. A list
 * is answered in turn, its last entry for every later request (a manifest that changes).
 */
const serveScripts: BrowserCommand<
  [host: string, files: Record<string, string | string[]>]
> = async ({ context }, host, files) => {
  const served = new Map<string, number>();
  await context.route(
    (url) => url.host === host,
    (route) => {
      const path = new URL(route.request().url()).pathname;
      const file = files[path];
      if (file === undefined) return route.fulfill({ status: 404, body: "" });
      const count = served.get(path) ?? 0;
      served.set(path, count + 1);
      const body = typeof file === "string" ? file : (file[Math.min(count, file.length - 1)] ?? "");
      return route.fulfill({
        status: 200,
        contentType: path.endsWith(".json")
          ? "application/json; charset=utf-8"
          : "text/javascript; charset=utf-8",
        headers: { "access-control-allow-origin": "*" },
        body,
      });
    },
  );
};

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
        commands: { watchHost, requestsTo, serveScripts },
      },
    },
  }),
);
