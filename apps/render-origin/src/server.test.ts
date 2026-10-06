import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { signAsset } from "@virta/schema/signing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AssetCache } from "./cache";
import { RuntimeBundle, runtimeBundleVersion } from "./routes/runtime";
import { createRenderOrigin, type RenderOrigin } from "./server";
import { createAssetVerifier } from "./signing";
import type { AssetRecord } from "./storage";
import type { AddressInfo } from "node:net";

const KEY = { kid: "k1", secret: "k".repeat(32) };
const WS = "0b1c2d3e-4f50-4617-8a9b-0c1d2e3f4a5b";
const OTHER_WS = "1b1c2d3e-4f50-4617-8a9b-0c1d2e3f4a5b";
const PNG = "6f9619ff-8b86-4011-b42d-00c04fc96401";
const SVG = "6f9619ff-8b86-4011-b42d-00c04fc96402";
const FOREIGN = "6f9619ff-8b86-4011-b42d-00c04fc96403";
const MISSING = "6f9619ff-8b86-4011-b42d-00c04fc96404";
const RUNTIME_SOURCE = "window.virta = {};\n";

const records: Record<string, AssetRecord & { content: string }> = {
  [PNG]: {
    workspaceId: WS,
    mime: "image/png",
    sha256: "a".repeat(64),
    size: 3,
    storageKey: "png",
    content: "png",
  },
  [SVG]: {
    workspaceId: WS,
    mime: "image/svg+xml",
    sha256: "b".repeat(64),
    size: 5,
    storageKey: "svg",
    content: "<svg>",
  },
  [FOREIGN]: {
    workspaceId: OTHER_WS,
    mime: "image/png",
    sha256: "c".repeat(64),
    size: 3,
    storageKey: "foreign",
    content: "abc",
  },
};

describe("render origin", () => {
  let dir: string;
  let origin: RenderOrigin;
  let base: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "virta-runtime-"));
    await writeFile(join(dir, "index.js"), RUNTIME_SOURCE);
    origin = createRenderOrigin({
      verify: createAssetVerifier({ keyring: { current: KEY }, maxTtlSeconds: 3600 }),
      lookup: (id) => Promise.resolve(records[id]),
      store: {
        get: (key) => {
          const record = Object.values(records).find((r) => r.storageKey === key);
          return Promise.resolve(
            record && {
              body: Readable.from([Buffer.from(record.content)]),
              contentLength: record.size,
            },
          );
        },
      },
      cache: new AssetCache(1024),
      runtime: new RuntimeBundle(join(dir, "index.js")),
    });
    await new Promise<void>((resolve) => origin.server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(origin.server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    origin.server.close();
    await rm(dir, { recursive: true });
  });

  function assetUrl(assetId: string, ws = WS, ttl = 600): string {
    const exp = Math.floor(Date.now() / 1000) + ttl;
    const query = new URLSearchParams(signAsset({ assetId, workspaceId: ws, exp }, KEY));
    return `${base}/a/${assetId}?${query.toString()}`;
  }

  it("answers 200 on /health", async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("answers 404 elsewhere", async () => {
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });

  it("serves an image with immutable caching, open CORS and no CSP", async () => {
    const res = await fetch(assetUrl(PNG), { headers: { origin: "null" } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("png");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("etag")).toBe(`"${"a".repeat(64)}"`);
    expect(res.headers.get("content-security-policy")).toBeNull();
  });

  it("sandboxes and downloads document-like types on direct navigation", async () => {
    const res = await fetch(assetUrl(SVG));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(res.headers.get("content-disposition")).toBe("attachment");
  });

  it("answers 304 for a matching If-None-Match", async () => {
    const res = await fetch(assetUrl(PNG), { headers: { "if-none-match": `"${"a".repeat(64)}"` } });
    expect(res.status).toBe(304);
  });

  it("serves repeated requests from the cache", async () => {
    const before = origin.metrics();
    await (await fetch(assetUrl(SVG))).text();
    const after = origin.metrics();
    expect(after.storeFetches).toBe(before.storeFetches);
    expect(after.assetCache.hits).toBe(before.assetCache.hits + 1);
  });

  it.each([
    ["no signature", () => `${base}/a/${PNG}`],
    ["an expired signature", () => assetUrl(PNG, WS, -1)],
    ["an expiry beyond the maximum TTL", () => assetUrl(PNG, WS, 7200)],
    ["a tampered workspace", () => assetUrl(PNG).replace(WS, OTHER_WS)],
    ["an asset of another workspace", () => assetUrl(FOREIGN)],
  ])("refuses %s with 403 without reflecting the query", async (_label, url) => {
    const res = await fetch(url());
    expect(res.status).toBe(403);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    expect(text).not.toContain(WS);
    expect(JSON.parse(text)).toMatchObject({ error: { code: "forbidden" } });
  });

  it("answers 404 for a validly signed missing asset", async () => {
    expect((await fetch(assetUrl(MISSING))).status).toBe(404);
  });

  it("answers preflights and refuses other methods", async () => {
    const preflight = await fetch(assetUrl(PNG), { method: "OPTIONS" });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-methods")).toBe("GET, HEAD");
    expect((await fetch(assetUrl(PNG), { method: "POST" })).status).toBe(405);
  });

  it("serves the runtime bundle by content version with immutable caching", async () => {
    const version = runtimeBundleVersion(Buffer.from(RUNTIME_SOURCE));
    const res = await fetch(`${base}/runtime/${version}.js`, { headers: { origin: "null" } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(RUNTIME_SOURCE);
    expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("names the current runtime version in a briefly cached manifest", async () => {
    const version = runtimeBundleVersion(Buffer.from(RUNTIME_SOURCE));
    const res = await fetch(`${base}/runtime/manifest.json`, { headers: { origin: "null" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ version, url: `/runtime/${version}.js` });
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("reloads a rebuilt runtime bundle and forgets the old version", async () => {
    const oldVersion = runtimeBundleVersion(Buffer.from(RUNTIME_SOURCE));
    const next = "window.virta = { v: 2 };\n";
    await writeFile(join(dir, "index.js"), next);
    const res = await fetch(`${base}/runtime/${runtimeBundleVersion(Buffer.from(next))}.js`);
    expect(await res.text()).toBe(next);
    expect((await fetch(`${base}/runtime/${oldVersion}.js`)).status).toBe(404);
  });

  it.each(["0.0.0", "..%2Fpackage", "%2E%2E"])("answers 404 for unknown version %s", async (v) => {
    expect((await fetch(`${base}/runtime/${v}.js`)).status).toBe(404);
  });
});
