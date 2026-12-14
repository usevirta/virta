import { NodeId } from "@virta/schema";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { autoHeightToWrite, writeAutoHeight } from "./auto-height";
import { fetchRuntimeManifest, loadFrameEnv, resolveRenderOrigin } from "./frame-env";
import { readBreakpointName, readFrameProps } from "./frame-props";
import { isNearViewport } from "./use-near-viewport";

describe("autoHeightToWrite", () => {
  it.each([
    [null, 300, null],
    [300, 300, null],
    [301, 300, null],
    [300.4, 300, null],
    [302, 300, 302],
    [298.2, 300, null],
    [120.2, 300, 121],
    [0, 300, null],
    [Number.NaN, 300, null],
  ])("measured %s with stored %s writes %s", (measured, stored, expected) => {
    expect(autoHeightToWrite(measured, stored)).toBe(expected);
  });

  it("writes the height outside the user's undo history", () => {
    const doc = new Y.Doc();
    const node = doc.getMap<unknown>("node");
    node.set("h", 100);
    const origins: unknown[] = [];
    doc.on("afterTransaction", (transaction: Y.Transaction) => origins.push(transaction.origin));
    writeAutoHeight(node, 640);
    expect(node.get("h")).toBe(640);
    expect(origins).toEqual(["system"]);
  });
});

describe("frame props", () => {
  it("reads viewport, clip and snapshot, tolerating bad peer values", () => {
    const project = projectWith([
      frame("frame0000001", { viewport: { breakpointId: "desktop", width: 1440, height: "auto" } }),
    ]);
    const node = project.boards.at(BOARD)?.record("nodes")?.at(NodeId.parse("frame0000001"))?.y;
    if (!node) throw new Error("missing node");
    expect(readFrameProps(node)).toEqual({
      viewport: { breakpointId: "desktop", width: 1440, height: "auto" },
      clip: true,
      snapshotId: null,
    });
    node.set("clip", "yes");
    expect(readFrameProps(node)?.clip).toBe(true);
    node.set("viewport", { width: -3, height: 10 });
    expect(readFrameProps(node)).toBeNull();
    expect(readBreakpointName(project, "desktop")).toBe("Desktop");
    expect(readBreakpointName(project, "tablet")).toBeNull();
    expect(readBreakpointName(project, undefined)).toBeNull();
  });
});

describe("isNearViewport", () => {
  const camera = { x: 0, y: 0, zoom: 1 };
  const size = { width: 1000, height: 800 };
  it.each([
    [{ x: 100, y: 100, w: 200, h: 200 }, true],
    [{ x: 1900, y: 0, w: 200, h: 200 }, true],
    [{ x: 2100, y: 0, w: 200, h: 200 }, false],
    [{ x: -1300, y: 0, w: 200, h: 200 }, false],
    [{ x: 0, y: -900, w: 200, h: 200 }, true],
  ])("%o is near: %s", (rect, near) => {
    expect(isNearViewport(rect, camera, size)).toBe(near);
  });

  it("counts everything as near before the canvas is measured", () => {
    expect(isNearViewport({ x: 1e5, y: 0, w: 1, h: 1 }, camera, { width: 0, height: 0 })).toBe(
      true,
    );
  });
});

describe("frame environment", () => {
  it("resolves the render origin", () => {
    expect(resolveRenderOrigin({ DEV: true })).toBe("http://localhost:3105");
    expect(resolveRenderOrigin({ DEV: false, VITE_RENDER_ORIGIN_URL: " https://r.example " })).toBe(
      "https://r.example",
    );
    expect(resolveRenderOrigin({ DEV: false })).toBeNull();
  });

  it("uses the render origin shell and only grants frame sources on opted-in pages", async () => {
    vi.stubEnv("VITE_RENDER_ORIGIN_URL", "https://render.example/");
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        Response.json({ version: "0123456789abcdef", url: "/runtime/0123456789abcdef.js" }),
      ),
    );
    try {
      const env = await loadFrameEnv();
      expect(env.shellUrl).toBe("https://render.example/frame-shell");
      const source = { html: "", css: "", managedCss: "", js: "" };
      expect(env.compose({ source })).not.toContain("frame-src");
      expect(env.compose({ source, allowFrames: true })).toContain("frame-src blob: data: https:");
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("validates the runtime manifest", async () => {
    const ok = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        Response.json({ version: "0123456789abcdef", url: "/runtime/0123456789abcdef.js" }),
      ),
    );
    await expect(fetchRuntimeManifest("http://r.test", ok)).resolves.toEqual({
      version: "0123456789abcdef",
      url: "/runtime/0123456789abcdef.js",
    });
    expect(ok.mock.calls[0]?.[0]).toEqual(new URL("http://r.test/runtime/manifest.json"));
    expect(ok.mock.calls[0]?.[1]).not.toHaveProperty("cache");
    // A refresh must see a new build: past the HTTP cache.
    await fetchRuntimeManifest("http://r.test", ok, true);
    expect(ok.mock.calls[1]?.[1]).toMatchObject({ cache: "no-store" });

    const snapshotEngine = {
      version: "fedcba9876543210",
      url: "/runtime/snapshot/fedcba9876543210.js",
      integrity: `sha384-${"A".repeat(64)}`,
    };
    const withEngine = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ version: "0123456789abcdef", url: "/r.js", snapshotEngine })),
    );
    await expect(fetchRuntimeManifest("http://r.test", withEngine)).resolves.toMatchObject({
      snapshotEngine,
    });

    const bad = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ version: "../x", url: "/x" })),
    );
    await expect(fetchRuntimeManifest("http://r.test", bad)).rejects.toThrow();
    const badIntegrity = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        Response.json({
          version: "0123456789abcdef",
          url: "/r.js",
          snapshotEngine: { ...snapshotEngine, integrity: 'sha384-"><script>' },
        }),
      ),
    );
    await expect(fetchRuntimeManifest("http://r.test", badIntegrity)).rejects.toThrow();
    const down = vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status: 503 })));
    await expect(fetchRuntimeManifest("http://r.test", down)).rejects.toThrow("HTTP 503");
  });
});
