import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import viteConfig from "../apps/web/vite.config";
import { APP_CSP, appCsp, EDITOR_CSP, editorCsp } from "../packages/render/src/csp";
import { frameShellUrl } from "../packages/render/src/frame-shell";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const shell = "https://render.example.com/frame-shell";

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
    expect(editorCsp(null)).toBe("frame-src 'none'; child-src 'none'; worker-src 'self'");
    expect(EDITOR_CSP).toBe(editorCsp(null));
    expect(APP_CSP).toBe(appCsp(null));
    expect(APP_CSP).toBe(`${EDITOR_CSP}; frame-ancestors 'none'`);
  });

  it("allows only the shell URL and keeps the app out of other sites' frames", () => {
    const policy = `frame-src ${shell}; child-src ${shell}; worker-src 'self'`;
    expect(editorCsp(shell)).toBe(policy);
    expect(appCsp(shell)).toBe(`${policy}; frame-ancestors 'none'`);
  });

  it("never grants the editor a whole scheme or a wildcard", () => {
    for (const url of [null, shell, frameShellUrl("http://localhost:3105")]) {
      expect(appCsp(url)).not.toMatch(/\*|(?:^|\s)(?:https:|blob:|data:)(?=\s|;|$)/);
    }
  });

  it("is sent by the Vite dev and preview servers", () => {
    const origin = process.env.VITE_RENDER_ORIGIN_URL || "http://localhost:3105";
    for (const headers of [viteConfig.server?.headers, viteConfig.preview?.headers]) {
      expect(headers?.["Content-Security-Policy"]).toBe(appCsp(frameShellUrl(origin)));
      expect(headers?.["X-Frame-Options"]).toBe("DENY");
    }
  });

  it("is sent by nginx for the app document, also on error responses", () => {
    const nginx = read("docker/web/nginx.conf");
    const pattern = /add_header\s+Content-Security-Policy\s+"([^"]*)"\s+always;/g;
    expect(nginx.match(/__APP_CSP__/g)).toHaveLength(1);
    expect(policies(nginx, pattern)).toEqual(["__APP_CSP__"]);
    const document = nginxDocumentLocation(nginx);
    expect(policies(document, pattern)).toEqual(["__APP_CSP__"]);
    expect(document).toMatch(/add_header\s+X-Frame-Options\s+"DENY"\s+always;/);
  });

  it("fills the nginx placeholder from the web build's render origin", () => {
    const dockerfile = read("apps/web/Dockerfile");
    expect(dockerfile).toContain('APP_CSP="$(node --import tsx scripts/print-app-csp.ts)"');
    expect(dockerfile).toContain(
      'sed "s|__APP_CSP__|$APP_CSP|g" docker/web/nginx.conf > /repo/nginx.conf',
    );
    expect(dockerfile).toContain("! grep -q '__APP_CSP__' /repo/nginx.conf");
    expect(dockerfile).toContain(
      "COPY --from=build /repo/nginx.conf /etc/nginx/conf.d/default.conf",
    );
    const print = (origin: string) =>
      execFileSync(process.execPath, ["--import", "tsx", "scripts/print-app-csp.ts"], {
        cwd: root,
        env: { ...process.env, VITE_RENDER_ORIGIN_URL: origin },
        encoding: "utf8",
      });
    expect(print("https://render.example.com/")).toBe(appCsp(shell));
    expect(print("")).toBe(APP_CSP);
  });

  it("is set by Caddy on every response of the single origin", () => {
    const caddy = read("docker/caddy/Caddyfile");
    expect(policies(caddy, /Content-Security-Policy\s+"([^"]*)"/g)).toEqual([
      appCsp("{$VIRTA_FRAME_SHELL_URL}"),
    ]);
    // Deferred: they replace the headers nginx sends instead of adding second copies.
    expect(caddy).toMatch(
      /header\s*\{\s*Content-Security-Policy\s+"[^"]*"\s*X-Frame-Options\s+"DENY"\s*defer\s*\}/,
    );
  });

  it("uses the same public render origin for the web build and the proxy", () => {
    const compose = read("docker-compose.yml");
    const web = compose.slice(compose.indexOf("  web:\n"), compose.indexOf("  proxy:\n"));
    const proxy = compose.slice(compose.indexOf("  proxy:\n"));
    const origin = "http://localhost:${RENDER_ORIGIN_HOST_PORT:-3105}";
    expect(web).toContain(`        VITE_RENDER_ORIGIN_URL: ${origin}\n`);
    expect(proxy).toContain(`      VIRTA_FRAME_SHELL_URL: ${origin}/frame-shell\n`);
  });
});
