import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import viteConfig from "../apps/web/vite.config";
import { APP_CSP, EDITOR_CSP } from "../packages/render/src/csp";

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

describe("editor and app document CSP", () => {
  it("allows no frame source and keeps same-origin workers", () => {
    expect(EDITOR_CSP).toBe("frame-src 'none'; child-src 'none'; worker-src 'self'");
  });

  it("extends to the app document, which no other site may frame", () => {
    expect(APP_CSP).toBe(`${EDITOR_CSP}; frame-ancestors 'none'`);
  });

  it("is sent by the Vite dev and preview servers", () => {
    for (const headers of [viteConfig.server?.headers, viteConfig.preview?.headers]) {
      expect(headers?.["Content-Security-Policy"]).toBe(APP_CSP);
      expect(headers?.["X-Frame-Options"]).toBe("DENY");
    }
  });

  it("is sent by nginx for the app document, also on error responses", () => {
    const nginx = read("docker/web/nginx.conf");
    const pattern = /add_header\s+Content-Security-Policy\s+"([^"]*)"\s+always;/g;
    expect(policies(nginx, pattern)).toEqual([APP_CSP]);
    const document = nginxDocumentLocation(nginx);
    expect(policies(document, pattern)).toEqual([APP_CSP]);
    expect(document).toMatch(/add_header\s+X-Frame-Options\s+"DENY"\s+always;/);
  });

  it("is set by Caddy on every response of the single origin", () => {
    const caddy = read("docker/caddy/Caddyfile");
    expect(policies(caddy, /Content-Security-Policy\s+"([^"]*)"/g)).toEqual([APP_CSP]);
    // Deferred: they replace the headers nginx sends instead of adding second copies.
    expect(caddy).toMatch(
      /header\s*\{\s*Content-Security-Policy\s+"[^"]*"\s*X-Frame-Options\s+"DENY"\s*defer\s*\}/,
    );
  });
});
