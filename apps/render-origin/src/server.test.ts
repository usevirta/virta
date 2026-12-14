import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { FRAME_SHELL_HTML, frameShellCsp } from "@virta/render/frame-shell";
import { signAsset } from "@virta/schema/signing";
import { assetVariantKey, type AssetVariant } from "@virta/schema/storage/keys";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AssetCache } from "./cache";
import { signedCacheControl } from "./http";
import { fallbackCacheControl } from "./routes/asset";
import {
  bundleIntegrity,
  RuntimeBundle,
  runtimeBundleVersion,
  SNAPSHOT_ENGINE_RETAINED_VERSIONS,
} from "./routes/runtime";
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
const PENDING = "6f9619ff-8b86-4011-b42d-00c04fc96405";
const REJECTED = "6f9619ff-8b86-4011-b42d-00c04fc96406";
const RUNTIME_SOURCE = "window.virta = {};\n";
const ENGINE_SOURCE = "window.engine = {};\n";

const records: Record<string, AssetRecord & { content: string }> = {
  [PNG]: {
    workspaceId: WS,
    mime: "image/png",
    sha256: "a".repeat(64),
    size: 3,
    storageKey: "png",
    status: "ready",
    content: "png",
  },
  [SVG]: {
    workspaceId: WS,
    mime: "image/svg+xml",
    sha256: "b".repeat(64),
    size: 5,
    storageKey: "svg",
    status: "ready",
    content: "<svg>",
  },
  [PENDING]: {
    workspaceId: WS,
    mime: "image/svg+xml",
    sha256: "d".repeat(64),
    size: 5,
    storageKey: "pending",
    status: "pending",
    content: "<svg>",
  },
  [REJECTED]: {
    workspaceId: WS,
    mime: "image/svg+xml",
    sha256: "e".repeat(64),
    size: 5,
    storageKey: "rejected",
    status: "rejected",
    content: "<svg>",
  },
  [FOREIGN]: {
    workspaceId: OTHER_WS,
    mime: "image/png",
    sha256: "c".repeat(64),
    size: 3,
    storageKey: "foreign",
    status: "ready",
    content: "abc",
  },
};

/** Renditions the worker has written: the PNG has a 256 px thumbnail and nothing else yet. */
const renditions: Record<string, string> = {
  [assetVariantKey(WS, "a".repeat(64), "256")]: "thumb",
};

describe("render origin", () => {
  let dir: string;
  let origin: RenderOrigin;
  let base: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "virta-runtime-"));
    await writeFile(join(dir, "index.js"), RUNTIME_SOURCE);
    await writeFile(join(dir, "snapshot.js"), ENGINE_SOURCE);
    origin = createRenderOrigin({
      frameAncestors: ["https://app.test"],
      verify: createAssetVerifier({ keyring: { current: KEY }, maxTtlSeconds: 3600 }),
      lookup: (id) => Promise.resolve(records[id]),
      store: {
        get: (key) => {
          const content =
            renditions[key] ?? Object.values(records).find((r) => r.storageKey === key)?.content;
          return Promise.resolve(
            content === undefined
              ? undefined
              : { body: Readable.from([Buffer.from(content)]), contentLength: content.length },
          );
        },
      },
      cache: new AssetCache(1024),
      runtime: new RuntimeBundle(join(dir, "index.js")),
      snapshotEngine: new RuntimeBundle(
        join(dir, "snapshot.js"),
        "Snapshot engine",
        SNAPSHOT_ENGINE_RETAINED_VERSIONS,
      ),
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

  function variantUrl(assetId: string, variant: AssetVariant, signed: AssetVariant = variant) {
    const exp = Math.floor(Date.now() / 1000) + 600;
    const query = new URLSearchParams(
      signAsset({ assetId, variant: signed, workspaceId: WS, exp }, KEY),
    );
    return `${base}/a/${assetId}/${variant}?${query.toString()}`;
  }

  it("answers 200 on /health", async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("answers 404 elsewhere", async () => {
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });

  it.each(["GET", "HEAD"])("serves the sandboxed frame shell for %s", async (method) => {
    const res = await fetch(`${base}/frame-shell`, {
      method,
      headers: { "sec-fetch-dest": "iframe" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("content-length")).toBe(String(Buffer.byteLength(FRAME_SHELL_HTML)));
    expect(res.headers.get("content-security-policy")).toBe(frameShellCsp(["https://app.test"]));
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    expect(res.headers.get("vary")).toBe("Sec-Fetch-Dest");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.text()).toBe(method === "HEAD" ? "" : FRAME_SHELL_HTML);
  });

  it("refuses top-level navigation to the frame shell", async () => {
    const res = await fetch(`${base}/frame-shell`, { headers: { "sec-fetch-dest": "document" } });
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((await fetch(`${base}/frame-shell/`)).status).toBe(404);
  });

  it.each(["POST", "OPTIONS"])("refuses %s on the frame shell", async (method) => {
    const res = await fetch(`${base}/frame-shell`, { method });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD");
  });

  it("serves an image with immutable caching, open CORS and no CSP", async () => {
    const res = await fetch(assetUrl(PNG), { headers: { origin: "null" } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("png");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toMatch(
      /^public, max-age=\d+, s-maxage=\d+, immutable$/,
    );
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

  it("caps max-age and s-maxage at the remaining signature lifetime", async () => {
    const maxAgesOf = (res: Response) => {
      const cacheControl = res.headers.get("cache-control") ?? "";
      expect(cacheControl).toContain("immutable");
      return [
        Number(/(?:^|, )max-age=(\d+)/.exec(cacheControl)?.[1]),
        Number(/s-maxage=(\d+)/.exec(cacheControl)?.[1]),
      ];
    };
    for (const ttl of [5, 600, 3000]) {
      const url = assetUrl(PNG, WS, ttl);
      const exp = Number(new URL(url).searchParams.get("exp"));
      for (const headers of [{}, { "if-none-match": `"${"a".repeat(64)}"` }]) {
        // The signature's remaining lifetime when the request was sent bounds it from above.
        const sentAt = Date.now() / 1000;
        const res = await fetch(url, { headers });
        const receivedAt = Date.now() / 1000;
        for (const maxAge of maxAgesOf(res)) {
          expect(maxAge).toBeLessThanOrEqual(exp - sentAt);
          expect(maxAge).toBeGreaterThanOrEqual(Math.floor(exp - receivedAt) - 1);
        }
      }
    }
  });

  it("rounds the remaining lifetime down", () => {
    const nowMs = 1_800_000_000_400;
    const exp = Math.floor(nowMs / 1000) + 600;
    const verify = createAssetVerifier({
      keyring: { current: KEY },
      maxTtlSeconds: 3600,
      now: () => nowMs,
    });
    const query = new URLSearchParams(signAsset({ assetId: PNG, workspaceId: WS, exp }, KEY));
    expect(verify(PNG, query)).toEqual({ workspaceId: WS, expiresAt: exp });
    // 599.6 seconds left: a cache may keep the response 599 seconds, not 600.
    expect(signedCacheControl(exp, nowMs)).toBe("public, max-age=599, s-maxage=599, immutable");
    expect(signedCacheControl(exp, (exp + 5) * 1000)).toContain("max-age=0,");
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

  it("never serves an SVG that is not sanitized yet, nor a rejected one", async () => {
    const pending = await fetch(assetUrl(PENDING));
    expect(pending.status).toBe(409);
    expect(pending.headers.get("retry-after")).toBe("2");
    expect(pending.headers.get("cache-control")).toBe("no-store");
    expect(await pending.json()).toMatchObject({ error: { code: "conflict" } });
    expect((await fetch(assetUrl(PENDING), { method: "HEAD" })).status).toBe(409);
    expect((await fetch(assetUrl(REJECTED))).status).toBe(404);
  });

  it("serves a rendered variant with its own ETag and cache entry", async () => {
    const res = await fetch(variantUrl(PNG, "256"));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("thumb");
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("etag")).toBe(`"${"a".repeat(64)}-256"`);
    expect(res.headers.get("cache-control")).toMatch(/immutable/);
    expect(await (await fetch(variantUrl(PNG, "256"))).text()).toBe("thumb");
    expect(await (await fetch(assetUrl(PNG))).text()).toBe("png");
    const revalidated = await fetch(variantUrl(PNG, "256"), {
      headers: { "if-none-match": `"${"a".repeat(64)}"` },
    });
    expect(revalidated.status).toBe(200);
  });

  it("serves the original, briefly cached, until a variant is rendered", async () => {
    const res = await fetch(variantUrl(PNG, "webp"));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("png");
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
  });

  it("caps the fallback's freshness at the signature's remaining lifetime", async () => {
    expect(fallbackCacheControl(1000, 990_000)).toBe("public, max-age=10");
    expect(fallbackCacheControl(1000, 999_500)).toBe("public, max-age=0");
    expect(fallbackCacheControl(1000, 2_000_000)).toBe("public, max-age=0");
    expect(fallbackCacheControl(10_000, 1_000_000)).toBe("public, max-age=60");
    const exp = Math.floor(Date.now() / 1000) + 5;
    const query = new URLSearchParams(
      signAsset({ assetId: PNG, variant: "webp", workspaceId: WS, exp }, KEY),
    );
    for (let i = 0; i < 2; i++) {
      // First streamed from storage, then from the cache: capped both times.
      const res = await fetch(`${base}/a/${PNG}/webp?${query.toString()}`);
      expect(await res.text()).toBe("png");
      expect(res.headers.get("cache-control")).toMatch(/^public, max-age=[0-5]$/);
    }
  });

  it("serves the original for a variant of an asset without renditions", async () => {
    const res = await fetch(variantUrl(SVG, "256"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/svg+xml");
    expect(await res.text()).toBe("<svg>");
  });

  it("refuses a variant signed for another rendition, and unknown variants", async () => {
    expect((await fetch(variantUrl(PNG, "1024", "256"))).status).toBe(403);
    const original = new URL(assetUrl(PNG));
    expect((await fetch(`${base}/a/${PNG}/256${original.search}`)).status).toBe(403);
    expect((await fetch(`${base}/a/${PNG}/2048${original.search}`)).status).toBe(404);
    expect((await fetch(variantUrl(PENDING, "256"))).status).toBe(409);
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
    const engine = runtimeBundleVersion(Buffer.from(ENGINE_SOURCE));
    expect(await res.json()).toEqual({
      version,
      url: `/runtime/${version}.js`,
      snapshotEngine: {
        version: engine,
        url: `/runtime/snapshot/${engine}.js`,
        integrity: bundleIntegrity(Buffer.from(ENGINE_SOURCE)),
      },
    });
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("serves the snapshot engine by content version, apart from the runtime", async () => {
    const version = runtimeBundleVersion(Buffer.from(ENGINE_SOURCE));
    const res = await fetch(`${base}/runtime/snapshot/${version}.js`, {
      headers: { origin: "null" },
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(ENGINE_SOURCE);
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    // Each path serves only its own bundle.
    expect((await fetch(`${base}/runtime/${version}.js`)).status).toBe(404);
    const runtime = runtimeBundleVersion(Buffer.from(RUNTIME_SOURCE));
    expect((await fetch(`${base}/runtime/snapshot/${runtime}.js`)).status).toBe(404);
  });

  it("keeps serving the engine versions a rebuild replaced", async () => {
    const first = runtimeBundleVersion(Buffer.from(ENGINE_SOURCE));
    expect((await fetch(`${base}/runtime/snapshot/${first}.js`)).status).toBe(200);
    const next = "window.engine = { v: 2 };\n";
    await writeFile(join(dir, "snapshot.js"), next);
    const manifest = (await (await fetch(`${base}/runtime/manifest.json`)).json()) as {
      snapshotEngine: { version: string };
    };
    expect(manifest.snapshotEngine.version).toBe(runtimeBundleVersion(Buffer.from(next)));
    const old = await fetch(`${base}/runtime/snapshot/${first}.js`);
    expect(old.status).toBe(200);
    expect(await old.text()).toBe(ENGINE_SOURCE);
    await writeFile(join(dir, "snapshot.js"), ENGINE_SOURCE);
  });

  it("matches the integrity of the engine to its content", () => {
    // sha384 of "abc" (FIPS 180-2), base64.
    expect(bundleIntegrity(Buffer.from("abc"))).toBe(
      "sha384-ywB1P0WjXou1oD1pmsZQBycsMqsO3tFjGotgWkP/W+2AhgcroefMI1i67KE0yCWn",
    );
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

describe("render origin cache lifetime with slow lookups and storage", () => {
  const START_MS = 1_800_000_000_000;
  const EXP = START_MS / 1000 + 600;
  let clock = START_MS;
  let origin: RenderOrigin;
  let base: string;

  beforeAll(async () => {
    const record = records[PNG];
    if (!record) throw new Error("No PNG record");
    // Every I/O step takes 100 seconds on the injected clock.
    const slow = <T>(value: T) => {
      clock += 100_000;
      return Promise.resolve(value);
    };
    origin = createRenderOrigin({
      verify: createAssetVerifier({
        keyring: { current: KEY },
        maxTtlSeconds: 3600,
        now: () => clock,
      }),
      lookup: (id) => slow(id === PNG ? record : undefined),
      store: {
        get: () =>
          slow({ body: Readable.from([Buffer.from(record.content)]), contentLength: record.size }),
      },
      cache: new AssetCache(0),
      runtime: new RuntimeBundle(join(tmpdir(), "missing-runtime.js")),
      snapshotEngine: new RuntimeBundle(join(tmpdir(), "missing-snapshot.js")),
      now: () => clock,
    });
    await new Promise<void>((resolve) => origin.server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(origin.server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    origin.server.close();
  });

  const fetchAt = (headers: Record<string, string> = {}) => {
    clock = START_MS;
    const query = new URLSearchParams(signAsset({ assetId: PNG, workspaceId: WS, exp: EXP }, KEY));
    return fetch(`${base}/a/${PNG}?${query.toString()}`, { headers });
  };

  it("computes max-age when the response is written, after lookup and storage", async () => {
    // Verified at 600 s left, looked up (500 s left), read from storage (400 s left).
    const res = await fetchAt();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=400, s-maxage=400, immutable");
  });

  it("does the same for a 304", async () => {
    const res = await fetchAt({ "if-none-match": `"${"a".repeat(64)}"` });
    expect(res.status).toBe(304);
    expect(res.headers.get("cache-control")).toBe("public, max-age=500, s-maxage=500, immutable");
  });
});

describe("RuntimeBundle", () => {
  it("retains a bounded number of replaced versions, also across a missing file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "virta-engine-"));
    const path = join(dir, "snapshot.js");
    const bundle = new RuntimeBundle(path, "Snapshot engine", 3);
    const versions: string[] = [];
    for (const n of [1, 2, 3, 4]) {
      const source = `window.engine = ${"x".repeat(n)};\n`;
      await writeFile(path, source);
      versions.push(runtimeBundleVersion(Buffer.from(source)));
      expect((await bundle.current())?.version).toBe(versions.at(-1));
      if (n === 3) {
        // Between two builds the file may be gone for a moment.
        await rm(path);
        expect(await bundle.current()).toBeUndefined();
      }
    }
    const [first, second, third, fourth] = versions;
    expect(await bundle.find(first!)).toBeUndefined();
    expect((await bundle.find(second!))?.version).toBe(second);
    expect((await bundle.find(third!))?.version).toBe(third);
    expect((await bundle.find(fourth!))?.version).toBe(fourth);
    await rm(dir, { recursive: true });
  });
});
