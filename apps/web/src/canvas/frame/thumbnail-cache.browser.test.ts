import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import {
  createThumbnailCache,
  slotKey,
  useFrameThumbnail,
  type ThumbnailCache,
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
const slot = (pageId: string, scope: ThumbnailScope = ADA): ThumbnailSlot => ({
  ...scope,
  pageId,
  snapshotId: null,
  viewport: { width: 1440, height: 900 },
});
const image = (seed: number) => pngHeader(10, 10, seed);
const newPrefix = () => `thumbnails-${crypto.randomUUID()}`;

/** Writes a raw record into the user's database, as a tampered or corrupted store would hold. */
async function writeRaw(prefix: string, userId: string, record: Record<string, unknown>) {
  const request = indexedDB.open(`${prefix}:${userId}`);
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error("open failed"));
    };
  });
  const transaction = db.transaction("thumbnails", "readwrite");
  transaction.objectStore("thumbnails").put(record);
  await new Promise((resolve) => {
    transaction.oncomplete = resolve;
  });
  db.close();
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("thumbnail cache in IndexedDB", () => {
  it("restores the latest image of a slot in a new session", async () => {
    const dbPrefix = newPrefix();
    const first = createThumbnailCache({ dbPrefix });
    await first.put(slot("p1"), input("<p>old</p>"), image(1));
    await first.put(slot("p1"), input("<p>new</p>"), image(2));
    await first.put(slot("p2"), input("<p>other</p>"), image(3));

    const second = createThumbnailCache({ dbPrefix });
    expect(second.get(slot("p1"))).toBeNull();
    await second.load(slot("p1"));
    expect(second.get(slot("p1"))).toBe(image(2));
    await second.load(slot("p3"));
    expect(second.get(slot("p3"))).toBeNull();
  });

  it("never shows one account's thumbnails to another with identical page ids", async () => {
    const dbPrefix = newPrefix();
    const shared = createThumbnailCache({ dbPrefix });
    await shared.put(slot("p1", ADA), input("<p>ada</p>"), image(1));
    await shared.load(slot("p1", BOB));
    expect(shared.get(slot("p1", BOB))).toBeNull();

    const bobSession = createThumbnailCache({ dbPrefix });
    await bobSession.load(slot("p1", BOB));
    expect(bobSession.get(slot("p1", BOB))).toBeNull();
    // Another project of the same user does not see it either.
    await bobSession.load(slot("p1", { ...ADA, projectId: "pr2" }));
    expect(bobSession.get(slot("p1", { ...ADA, projectId: "pr2" }))).toBeNull();
  });

  it("forgets a user's thumbnails on disk on sign-out", async () => {
    const dbPrefix = newPrefix();
    const cache = createThumbnailCache({ dbPrefix });
    await cache.put(slot("p1", ADA), input("a"), image(1));
    await cache.put(slot("p1", BOB), input("a"), image(2));
    await cache.clearUser("ada");
    expect(cache.get(slot("p1", ADA))).toBeNull();

    const next = createThumbnailCache({ dbPrefix });
    await next.load(slot("p1", ADA));
    await next.load(slot("p1", BOB));
    expect(next.get(slot("p1", ADA))).toBeNull();
    expect(next.get(slot("p1", BOB))).toBe(image(2));
    // The cleared cache keeps working for the next session of the same user.
    await cache.put(slot("p2", ADA), input("b"), image(3));
    const after = createThumbnailCache({ dbPrefix });
    await after.load(slot("p2", ADA));
    expect(after.get(slot("p2", ADA))).toBe(image(3));
  });

  it("keeps pages with identical sources apart", async () => {
    const dbPrefix = newPrefix();
    const first = createThumbnailCache({ dbPrefix });
    const same = input("<p>same</p>");
    await first.put(slot("p1"), same, image(1));
    await first.put(slot("p2"), same, image(2));

    const second = createThumbnailCache({ dbPrefix });
    await second.load(slot("p1"));
    await second.load(slot("p2"));
    expect(second.get(slot("p1"))).toBe(image(1));
    expect(second.get(slot("p2"))).toBe(image(2));
  });

  it("keeps a bounded number and size of thumbnails, dropping the oldest", async () => {
    const byCount = newPrefix();
    const counted = createThumbnailCache({ dbPrefix: byCount, maxStored: 2 });
    await counted.put(slot("p1"), input("1"), image(1));
    await counted.put(slot("p2"), input("2"), image(2));
    await counted.put(slot("p3"), input("3"), image(3));
    const bySize = newPrefix();
    const sized = createThumbnailCache({ dbPrefix: bySize, diskBudget: image(0).length * 2 });
    await sized.put(slot("p1"), input("1"), image(1));
    await sized.put(slot("p2"), input("2"), image(2));
    await sized.put(slot("p3"), input("3"), image(3));

    for (const dbPrefix of [byCount, bySize]) {
      const second = createThumbnailCache({ dbPrefix });
      for (const pageId of ["p1", "p2", "p3"]) await second.load(slot(pageId));
      expect(second.get(slot("p1"))).toBeNull();
      expect(second.get(slot("p2"))).toBe(image(2));
      expect(second.get(slot("p3"))).toBe(image(3));
    }
  });

  const QUOTA = () => new DOMException("The quota has been exceeded.", "QuotaExceededError");
  /** A `put` that throws at once, or whose request fails later and aborts its transaction. */
  const failures: [string, () => void][] = [
    [
      "at once",
      () => {
        vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
          throw QUOTA();
        });
      },
    ],
    [
      "asynchronously",
      () => {
        vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(function (
          this: IDBObjectStore,
        ) {
          const { transaction } = this;
          const request = { error: QUOTA(), onerror: null as (() => void) | null };
          queueMicrotask(() => {
            request.onerror?.();
            transaction.abort();
          });
          return request as unknown as IDBRequest<IDBValidKey>;
        });
      },
    ],
  ];

  it.each(failures)(
    "frees space and stores the new thumbnail when the quota is exceeded %s",
    async (_label, failOnce) => {
      const dbPrefix = newPrefix();
      const cache = createThumbnailCache({ dbPrefix });
      for (const [index, pageId] of ["p1", "p2", "p3", "p4"].entries()) {
        await cache.put(slot(pageId), input(pageId), image(index));
      }
      failOnce();
      // Fails once, then goes through after the oldest half was dropped.
      await cache.put(slot("p5"), input("p5"), image(5));

      const second = createThumbnailCache({ dbPrefix });
      for (const pageId of ["p1", "p2", "p3", "p4", "p5"]) await second.load(slot(pageId));
      expect(second.get(slot("p1"))).toBeNull();
      expect(second.get(slot("p2"))).toBeNull();
      expect(second.get(slot("p3"))).toBe(image(2));
      expect(second.get(slot("p5"))).toBe(image(5));
    },
  );

  it.each([
    ["an svg image", "data:image/svg+xml;charset=utf-8,%3Csvg%3E%3Cinput%20value%3D%22x%22%3E"],
    ["an html document", "data:text/html;base64,PGh0bWw+"],
    ["a bitmap over the size limit", pngHeader(4096, 4096)],
    ["a long string", pngHeader(10, 10) + "A".repeat(2_000_004)],
    ["no image", undefined],
  ])("ignores a stored record holding %s", async (_label, bad) => {
    const dbPrefix = newPrefix();
    const first = createThumbnailCache({ dbPrefix });
    await first.put(slot("p1"), input("a"), image(1));
    const key = slotKey(slot("p1"));
    await writeRaw(dbPrefix, "ada", {
      key: `${key}/tampered`,
      slot: key,
      image: bad,
      bytes: 10,
      at: Date.now() + 60_000,
    });
    const second = createThumbnailCache({ dbPrefix });
    await second.load(slot("p1"));
    expect(second.get(slot("p1"))).toBeNull();
  });
});

describe("clearing a user", () => {
  it("drops a read that was still running", async () => {
    const dbPrefix = newPrefix();
    await createThumbnailCache({ dbPrefix }).put(slot("p1"), input("a"), image(1));
    const cache = createThumbnailCache({ dbPrefix });
    // Signed out right after the read was sent to IndexedDB.
    let clearing: Promise<void> = Promise.resolve();
    type OpenCursor = (
      this: IDBIndex,
      ...args: Parameters<IDBIndex["openCursor"]>
    ) => ReturnType<IDBIndex["openCursor"]>;
    const openCursor = Object.getOwnPropertyDescriptor(IDBIndex.prototype, "openCursor")
      ?.value as OpenCursor;
    vi.spyOn(IDBIndex.prototype, "openCursor").mockImplementationOnce(function (
      this: IDBIndex,
      ...args: Parameters<IDBIndex["openCursor"]>
    ) {
      const request = openCursor.apply(this, args);
      clearing = cache.clearUser("ada");
      return request;
    });
    await cache.load(slot("p1"));
    await clearing;
    expect(cache.get(slot("p1"))).toBeNull();
  });

  it("drops a write that was still running", async () => {
    const dbPrefix = newPrefix();
    const cache = createThumbnailCache({ dbPrefix });
    await cache.put(slot("p0"), input("0"), image(0));
    // Signed out (and the database deleted) while the capture was being hashed.
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(async (...args) => {
      await cache.clearUser("ada");
      return digest(...args);
    });
    await cache.put(slot("p1"), input("a"), image(1));
    expect(cache.get(slot("p1"))).toBeNull();
    const next = createThumbnailCache({ dbPrefix });
    await next.load(slot("p1"));
    await next.load(slot("p0"));
    expect(next.get(slot("p1"))).toBeNull();
    expect(next.get(slot("p0"))).toBeNull();
  });

  it("clears the user in the editor's other tabs too", async () => {
    const dbPrefix = newPrefix();
    const thisTab = createThumbnailCache({ dbPrefix });
    const otherTab = createThumbnailCache({ dbPrefix });
    await otherTab.put(slot("p1", ADA), input("a"), image(1));
    await otherTab.put(slot("p1", BOB), input("a"), image(2));
    await thisTab.clearUser("ada");
    await expect.poll(() => otherTab.get(slot("p1", ADA))).toBeNull();
    expect(otherTab.get(slot("p1", BOB))).toBe(image(2));
    // A read the other tab started before hearing of it is dropped as well.
    await otherTab.load(slot("p1", ADA));
    expect(otherTab.get(slot("p1", ADA))).toBeNull();
  });
});

describe("useFrameThumbnail", () => {
  function Thumbnail({
    slot: shown,
    cache,
  }: {
    slot: ThumbnailSlot | null;
    cache: ThumbnailCache;
  }) {
    const src = useFrameThumbnail(shown, cache);
    return createElement("output", { "data-testid": "thumb" }, src ?? "none");
  }

  it("shows a thumbnail evicted from memory again when its frame is back on screen", async () => {
    const dbPrefix = newPrefix();
    const cache = createThumbnailCache({ dbPrefix, memoryBudget: image(0).length });
    await cache.put(slot("p1"), input("1"), image(1));
    const screen = await render(createElement(Thumbnail, { slot: slot("p1"), cache }));
    const shown = () => screen.getByTestId("thumb").element().textContent;
    await expect.poll(shown).toBe(image(1));

    // On screen: other captures do not evict it.
    await cache.put(slot("p2"), input("2"), image(2));
    expect(shown()).toBe(image(1));

    // Panned away: it is evicted from memory by the next capture.
    await screen.rerender(createElement(Thumbnail, { slot: null, cache }));
    await cache.put(slot("p3"), input("3"), image(3));
    expect(cache.get(slot("p1"))).toBeNull();

    // Panned back: loaded from IndexedDB and shown again.
    await screen.rerender(createElement(Thumbnail, { slot: slot("p1"), cache }));
    await expect.poll(shown).toBe(image(1));
  });
});
