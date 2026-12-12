import { describe, expect, it, vi } from "vitest";
import {
  createThumbnailCache,
  slotKey,
  appearanceKey,
  sourceHash,
  type ThumbnailScope,
  type ThumbnailSlot,
} from "./thumbnail-cache";
import { pngHeader } from "./thumbnail-test-utils";
import type { FrameDocumentInput } from "./FrameHost";

const input = (html: string): FrameDocumentInput => ({
  source: { html, css: "", js: "", managedCss: "" },
});
const ADA: ThumbnailScope = { userId: "ada", workspaceId: "w1", projectId: "pr1" };
const BOB: ThumbnailScope = { userId: "bob", workspaceId: "w1", projectId: "pr1" };
const slot = (pageId: string, patch: Partial<ThumbnailSlot> = {}): ThumbnailSlot => ({
  ...ADA,
  pageId,
  snapshotId: null,
  viewport: { width: 1440, height: "auto" },
  ...patch,
});
/** Distinct valid images of the same length. */
const image = (seed: number) => pngHeader(10, 10, seed);

describe("thumbnail keys", () => {
  it("tells user, workspace, project, page, snapshot and viewport apart", () => {
    const keys = new Set([
      slotKey(slot("p1")),
      slotKey(slot("p2")),
      slotKey(slot("p1", { snapshotId: "s1" })),
      slotKey(slot("p1", { viewport: { width: 1440, height: 900 } })),
      slotKey(slot("p1", { viewport: { width: 390, height: "auto" } })),
      slotKey(slot("p1", { userId: "bob" })),
      slotKey(slot("p1", { workspaceId: "w2" })),
      slotKey(slot("p1", { projectId: "pr2" })),
      // Separators inside ids cannot forge another slot.
      slotKey(slot("a/b", { projectId: "pr1" })),
      slotKey(slot("b", { projectId: "pr1/a" })),
    ]);
    expect(keys.size).toBe(10);
  });

  it("hashes the whole page source", async () => {
    const base = await sourceHash(input("<p>a</p>"));
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(await sourceHash(input("<p>a</p>"))).toBe(base);
    expect(await sourceHash(input("<p>b</p>"))).not.toBe(base);
    const styled = input("<p>a</p>");
    styled.source.managedCss = "p { color: red }";
    expect(await sourceHash(styled)).not.toBe(base);
    expect(await sourceHash({ ...input("<p>a</p>"), meta: { title: "T", tags: [] } })).not.toBe(
      base,
    );
  });

  it("hashes the token sheet and modes, so a token change invalidates the thumbnail", async () => {
    const plain = await sourceHash(input("<p>a</p>"));
    const tokens = { ...input("<p>a</p>"), tokensCss: ":root { --c: red; }" };
    const hashed = await sourceHash(tokens);
    expect(hashed).not.toBe(plain);
    expect(await sourceHash({ ...tokens, tokensCss: ":root { --c: blue; }" })).not.toBe(hashed);
    expect(await sourceHash({ ...tokens, htmlAttributes: { "data-mode-theme": "dark" } })).not.toBe(
      hashed,
    );
    expect(appearanceKey(":root { --c: red; }", {})).not.toBe(appearanceKey("", {}));
    expect(appearanceKey("", { "data-mode-theme": "dark" })).toBe(
      appearanceKey("", { "data-mode-theme": "dark" }),
    );
    expect(slotKey({ ...slot("p1"), appearance: "0a1b2c3d" })).not.toBe(slotKey(slot("p1")));
  });

  it("hashes the snapshot actions and determinism", async () => {
    const snapshot = { seed: "snap0001", deterministic: false, actions: [] };
    const plain = await sourceHash(input("<p>a</p>"));
    const replayed = await sourceHash({ ...input("<p>a</p>"), snapshot });
    expect(replayed).not.toBe(plain);
    const hashes = await Promise.all([
      sourceHash({ ...input("<p>a</p>"), snapshot: { ...snapshot, deterministic: true } }),
      sourceHash({
        ...input("<p>a</p>"),
        snapshot: { ...snapshot, actions: [{ t: "wait", ms: 10 }] },
      }),
    ]);
    for (const hash of hashes) expect(hash).not.toBe(replayed);
  });
});

describe("thumbnail cache in memory", () => {
  it("serves the latest image of a slot and notifies on change", async () => {
    const cache = createThumbnailCache({ indexedDB: null });
    const listener = vi.fn();
    cache.subscribe(listener);
    expect(cache.get(slot("p1"))).toBeNull();
    await cache.put(slot("p1"), input("a"), image(1));
    await cache.put(slot("p1"), input("b"), image(2));
    expect(cache.get(slot("p1"))).toBe(image(2));
    expect(listener).toHaveBeenCalledTimes(2);
    // The same image again changes nothing.
    await cache.put(slot("p1"), input("b"), image(2));
    expect(listener).toHaveBeenCalledTimes(2);
    await cache.load(slot("p1"));
    expect(cache.get(slot("p2"))).toBeNull();
  });

  it("accepts only bounded bitmap images", async () => {
    const cache = createThumbnailCache({ indexedDB: null });
    for (const bad of [
      "data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C%2Fsvg%3E",
      "data:text/html;base64,PGh0bWw+",
      pngHeader(4096, 4096),
    ]) {
      await cache.put(slot("p1"), input("a"), bad);
    }
    expect(cache.get(slot("p1"))).toBeNull();
  });

  it("keeps each account's thumbnails apart, even for identical page ids", async () => {
    const cache = createThumbnailCache({ indexedDB: null });
    await cache.put({ ...slot("p1"), ...ADA }, input("a"), image(1));
    expect(cache.get({ ...slot("p1"), ...BOB })).toBeNull();
    await cache.put({ ...slot("p1"), ...BOB }, input("a"), image(2));
    await cache.clearUser("ada");
    expect(cache.get({ ...slot("p1"), ...ADA })).toBeNull();
    expect(cache.get({ ...slot("p1"), ...BOB })).toBe(image(2));
  });

  it("drops the least recently used images beyond the memory budget, never pinned ones", async () => {
    const cache = createThumbnailCache({ indexedDB: null, memoryBudget: image(0).length * 2 });
    await cache.put(slot("p1"), input(""), image(1));
    await cache.put(slot("p2"), input(""), image(2));
    // Using p1 makes p2 the least recently used.
    await cache.load(slot("p1"));
    await cache.put(slot("p3"), input(""), image(3));
    expect(cache.get(slot("p1"))).toBe(image(1));
    expect(cache.get(slot("p2"))).toBeNull();
    expect(cache.get(slot("p3"))).toBe(image(3));

    // p1 is on screen: newer captures evict around it, over budget if they must.
    const unpin = cache.pin(slot("p1"));
    await cache.put(slot("p4"), input(""), image(4));
    await cache.put(slot("p5"), input(""), image(5));
    expect(cache.get(slot("p1"))).toBe(image(1));
    expect(cache.get(slot("p4"))).toBeNull();
    expect(cache.get(slot("p5"))).toBe(image(5));
    unpin();
    await cache.put(slot("p6"), input(""), image(6));
    expect(cache.get(slot("p1"))).toBeNull();
  });
});
