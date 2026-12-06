import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import viteConfig from "../apps/web/vite.config";
import { EDITOR_CSP } from "../packages/render/src/csp";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");

/** Every value a config file gives the `Content-Security-Policy` header. */
function policies(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].map((match) => match[1] ?? "");
}

/** The `location /` block of the nginx config (the one serving index.html). */
function nginxDocumentLocation(text: string): string {
  const start = text.indexOf("location / {");
  const end = text.indexOf("}", start);
  if (start < 0 || end < 0) throw new Error("nginx.conf has no `location /` block");
  return text.slice(start, end);
}

describe("editor document CSP", () => {
  it("allows no frame source and keeps same-origin workers", () => {
    expect(EDITOR_CSP).toBe("frame-src 'none'; child-src 'none'; worker-src 'self'");
  });

  it("is sent by the Vite dev and preview servers", () => {
    expect(viteConfig.server?.headers?.["Content-Security-Policy"]).toBe(EDITOR_CSP);
    expect(viteConfig.preview?.headers?.["Content-Security-Policy"]).toBe(EDITOR_CSP);
  });

  it("is sent by nginx for the app document, also on error responses", () => {
    const nginx = read("docker/web/nginx.conf");
    const pattern = /add_header\s+Content-Security-Policy\s+"([^"]*)"\s+always;/g;
    expect(policies(nginx, pattern)).toEqual([EDITOR_CSP]);
    expect(policies(nginxDocumentLocation(nginx), pattern)).toEqual([EDITOR_CSP]);
  });

  it("is set by Caddy on every response of the single origin", () => {
    const caddy = read("docker/caddy/Caddyfile");
    expect(policies(caddy, /Content-Security-Policy\s+"([^"]*)"/g)).toEqual([EDITOR_CSP]);
    // Deferred: it replaces the header nginx sends instead of adding a second copy.
    expect(caddy).toMatch(/header\s*\{\s*Content-Security-Policy\s+"[^"]*"\s*defer\s*\}/);
  });
});
