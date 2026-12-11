import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ASSET_URL_BATCH,
  ASSET_URL_REFRESH_MARGIN_MS,
  ASSET_URL_RETRY_MS,
  AssetUrlsResponse,
  createAssetUrlStore,
  type AssetUrlEntry,
  type AssetUrlsAnswer,
  type AssetUrlsRequest,
} from "./useAssetResolver";
import type { AssetReference } from "@virta/render/assets";

const HOUR = 3_600_000;
const A = "6f9619ff-8b86-4011-b42d-00c04fc96401";
const B = "6f9619ff-8b86-4011-b42d-00c04fc96402";
const SVG = "6f9619ff-8b86-4011-b42d-00c04fc96403";

const id = (value: string): AssetReference => ({ kind: "id", id: value });
const alias = (value: string): AssetReference => ({ kind: "alias", alias: value });
const uuid = (n: number) => `6f9619ff-8b86-4011-b42d-${n.toString(16).padStart(12, "0")}`;

function ready(assetId: string, url: string, expiresIn = 24 * HOUR): AssetUrlEntry {
  return {
    status: "ready",
    assetId,
    mime: "image/png",
    url,
    expiresAt: new Date(Date.now() + expiresIn).toISOString(),
  };
}

const answer = (
  ids: Record<string, AssetUrlEntry> = {},
  aliases: Record<string, AssetUrlEntry> = {},
): AssetUrlsAnswer => ({
  ids: new Map(Object.entries(ids)),
  aliases: new Map(Object.entries(aliases)),
});

/** A store whose signing endpoint answers with `respond`, recording the requests. */
function storeWith(
  respond: (request: AssetUrlsRequest) => Promise<AssetUrlsAnswer>,
  retained?: number,
) {
  const requests: AssetUrlsRequest[] = [];
  const store = createAssetUrlStore({
    fetchUrls: (request) => {
      requests.push(request);
      return respond(request);
    },
    timeoutMs: 5000,
    ...(retained === undefined ? {} : { retained }),
  });
  const changes = vi.fn();
  store.subscribe(changes);
  return { store, requests, changes };
}

/** Answers ids with `<id>-url` and aliases with `@<alias>-url`, both ready. */
const signAll = (request: AssetUrlsRequest): Promise<AssetUrlsAnswer> =>
  Promise.resolve(
    answer(
      Object.fromEntries(request.ids.map((key) => [key, ready(key, `${key}-url`)])),
      Object.fromEntries(request.aliases.map((key) => [key, ready(key, `@${key}-url`)])),
    ),
  );

describe("asset URL store", () => {
  const frame = {};
  const other = {};

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("signs the references of every frame of a task in one batch and resolves them", async () => {
    const { store, requests, changes } = storeWith(signAll);
    store.use(frame, [id(A), alias("logo")]);
    store.use(other, [id(A), id(B)]);
    expect(store.settled([id(A)])).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toEqual([{ ids: [A, B], aliases: ["logo"] }]);
    expect(changes).toHaveBeenCalledTimes(1);
    expect(store.settled([id(A), id(B), alias("logo")])).toBe(true);
    expect(store.resolve(id(A))).toBe(`${A}-url`);
    expect(store.resolve(alias("logo"))).toBe("@logo-url");
    expect(store.keyOf([id(A), alias("logo")])).toBe(`${A}=${A}-url @logo=@logo-url`);

    store.use(frame, [id(A), alias("logo")]);
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(1);
  });

  it("settles malformed references locally and never sends them", async () => {
    const { store, requests } = storeWith(signAll);
    const references = [id(A), id("not-a-uuid"), alias("x".repeat(129)), alias("bad alias")];
    store.use(frame, references);
    expect(store.settled(references.slice(1))).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toEqual([{ ids: [A], aliases: [] }]);
    expect(store.keyOf(references.slice(1, 2))).toBe("not-a-uuid=invalid");
    expect(store.resolve(id(A))).toBe(`${A}-url`);
  });

  it("splits large batches", async () => {
    const { store, requests } = storeWith(signAll);
    store.use(
      frame,
      Array.from({ length: ASSET_URL_BATCH + 1 }, (_, i) => id(uuid(i))),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(requests.map((request) => request.ids.length)).toEqual([ASSET_URL_BATCH, 1]);
  });

  it("keeps forbidden and missing answers unresolved but settled", async () => {
    const { store } = storeWith(() =>
      Promise.resolve(answer({ [A]: { status: "forbidden" } }, { gone: { status: "not_found" } })),
    );
    const references = [id(A), alias("gone"), id(B)];
    store.use(frame, references);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.settled(references)).toBe(true);
    expect(references.map((reference) => store.resolve(reference))).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(store.keyOf(references)).toBe(`${A}=forbidden @gone=not_found ${B}=not_found`);
  });

  it("asks again for a pending asset, backing off, until it is ready", async () => {
    let calls = 0;
    const { store, requests, changes } = storeWith(() =>
      Promise.resolve(
        answer({
          [SVG]: ++calls < 3 ? { status: "pending", assetId: SVG } : ready(SVG, "svg-url"),
        }),
      ),
    );
    store.use(frame, [id(SVG)]);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.settled([id(SVG)])).toBe(true);
    expect(store.resolve(id(SVG))).toBeUndefined();
    expect(changes).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(ASSET_URL_RETRY_MS);
    expect(requests).toHaveLength(2);
    // Still pending: nothing changed for the frames, the next try waits twice as long.
    expect(changes).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(ASSET_URL_RETRY_MS);
    expect(requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(ASSET_URL_RETRY_MS);
    expect(requests).toHaveLength(3);
    expect(store.resolve(id(SVG))).toBe("svg-url");
    expect(changes).toHaveBeenCalledTimes(2);
  });

  it("signs again shortly before expiry, giving frames the new URL", async () => {
    let version = 0;
    const { store, requests } = storeWith(() =>
      Promise.resolve(answer({ [A]: ready(A, `a-url-${++version}`, HOUR) })),
    );
    store.use(frame, [id(A)]);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.resolve(id(A))).toBe("a-url-1");
    await vi.advanceTimersByTimeAsync(HOUR - ASSET_URL_REFRESH_MARGIN_MS - 1000);
    expect(requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(requests).toHaveLength(2);
    expect(store.resolve(id(A))).toBe("a-url-2");
  });

  it("keeps a URL while it is valid through failed refreshes, backing off, then lets it expire", async () => {
    let calls = 0;
    const { store, requests, changes } = storeWith(() =>
      ++calls === 1
        ? Promise.resolve(answer({ [A]: ready(A, "a-url", HOUR) }))
        : Promise.reject(new Error("offline")),
    );
    store.use(frame, [id(A)]);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(HOUR - ASSET_URL_REFRESH_MARGIN_MS);
    expect(requests).toHaveLength(2);
    expect(store.resolve(id(A))).toBe("a-url");
    // Failed refreshes back off: 2 s, then 4 s, then 8 s...
    await vi.advanceTimersByTimeAsync(ASSET_URL_RETRY_MS);
    expect(requests).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(ASSET_URL_RETRY_MS);
    expect(requests).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(ASSET_URL_RETRY_MS);
    expect(requests).toHaveLength(4);
    expect(changes).toHaveBeenCalledTimes(1);

    // At expiry the URL stops resolving and the frames hear about it.
    await vi.advanceTimersByTimeAsync(ASSET_URL_REFRESH_MARGIN_MS);
    expect(store.resolve(id(A))).toBeUndefined();
    expect(store.keyOf([id(A)])).toBe(`${A}=error`);
    expect(changes).toHaveBeenCalledTimes(2);
    // Ten minutes of failures: five backoff steps, then at most one try a minute.
    expect(requests.length).toBeLessThanOrEqual(2 + 5 + 11);
  });

  it("settles failed and timed out requests as unresolved and retries them", async () => {
    let calls = 0;
    const { store, requests } = storeWith((request) => {
      calls++;
      if (calls === 1) return Promise.reject(new Error("offline"));
      if (calls === 2) return new Promise<never>(() => undefined);
      return signAll(request);
    });
    store.use(frame, [id(A)]);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.settled([id(A)])).toBe(true);
    expect(store.keyOf([id(A)])).toBe(`${A}=error`);
    await vi.advanceTimersByTimeAsync(ASSET_URL_RETRY_MS);
    expect(requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(2 * ASSET_URL_RETRY_MS);
    expect(requests).toHaveLength(3);
    expect(store.resolve(id(A))).toBe(`${A}-url`);
  });

  it("does not spin while a retry is in flight", async () => {
    let calls = 0;
    let resolveSlow: (value: AssetUrlsAnswer) => void = () => undefined;
    const respond = vi.fn((request: AssetUrlsRequest) => {
      calls++;
      if (calls === 1)
        return Promise.resolve(answer({ [SVG]: { status: "pending", assetId: SVG } }));
      return new Promise<AssetUrlsAnswer>((resolve) => {
        resolveSlow = resolve;
      }).then(() => signAll(request));
    });
    const { store } = storeWith(respond);
    store.use(frame, [id(SVG)]);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(ASSET_URL_RETRY_MS);
    expect(calls).toBe(2);
    // The slow request is in flight past its deadline: no timer is due until it settles.
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(4000);
    expect(calls).toBe(2);
    resolveSlow(answer());
    await vi.advanceTimersByTimeAsync(0);
    expect(store.resolve(id(SVG))).toBe(`${SVG}-url`);
  });

  it("forgets aliases on invalidation, dropping answers to earlier requests", async () => {
    let target = "one";
    const slow: ((value: AssetUrlsAnswer) => void)[] = [];
    let deferred = false;
    const { store, requests, changes } = storeWith(() => {
      const current = answer({ [A]: ready(A, "a-url") }, { logo: ready(target, `${target}-url`) });
      if (!deferred) return Promise.resolve(current);
      return new Promise<AssetUrlsAnswer>((resolve) => {
        slow.push(() => {
          resolve(current);
        });
      });
    });
    const references = [id(A), alias("logo")];
    store.use(frame, references);
    await vi.advanceTimersByTimeAsync(0);
    const before = store.keyOf(references);

    // A refresh of the alias is in flight when it is repointed: its answer is stale.
    deferred = true;
    store.invalidate();
    store.use(frame, references);
    await vi.advanceTimersByTimeAsync(0);
    deferred = false;
    target = "two";
    store.invalidate();
    store.use(frame, references);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.resolve(alias("logo"))).toBe("two-url");
    slow.forEach((finish) => {
      finish(answer());
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.resolve(alias("logo"))).toBe("two-url");
    expect(requests.at(-1)).toEqual({ ids: [], aliases: ["logo"] });
    expect(store.resolve(id(A))).toBe("a-url");
    expect(store.keyOf(references)).not.toBe(before);
    expect(changes).toHaveBeenCalled();
  });

  it("stops retrying references no frame uses and bounds what it keeps", async () => {
    const { store, requests } = storeWith(
      (request) =>
        Promise.resolve(
          answer(
            Object.fromEntries(
              request.ids.map((key) => [key, { status: "pending", assetId: key }]),
            ),
          ),
        ),
      2,
    );
    store.use(frame, [id(A)]);
    store.use(other, [id(B)]);
    await vi.advanceTimersByTimeAsync(0);
    // The frame's edit drops A; the other frame unmounts.
    store.use(frame, [id(SVG)]);
    store.release(other);
    await vi.advanceTimersByTimeAsync(0);
    expect(requests.at(-1)).toEqual({ ids: [SVG], aliases: [] });
    const sent = requests.length;
    await vi.advanceTimersByTimeAsync(10 * ASSET_URL_RETRY_MS);
    expect(requests.slice(sent).every((request) => request.ids.join() === SVG)).toBe(true);
    // At most two answers kept, the used one among them.
    expect(store.settled([id(SVG)])).toBe(true);
    expect([id(A), id(B)].filter((reference) => store.settled([reference]))).toHaveLength(1);
  });

  it("rearms the retry of a retained reference a frame uses again", async () => {
    let calls = 0;
    const { store, requests } = storeWith(() =>
      Promise.resolve(
        answer({
          [SVG]: ++calls === 1 ? { status: "pending", assetId: SVG } : ready(SVG, "svg-url"),
        }),
      ),
    );
    store.use(frame, [id(SVG)]);
    await vi.advanceTimersByTimeAsync(0);
    // The frame goes away, then comes back before the retry is due: nothing else happens.
    store.release(frame);
    await vi.advanceTimersByTimeAsync(ASSET_URL_RETRY_MS / 2);
    store.use(frame, [id(SVG)]);
    await vi.advanceTimersByTimeAsync(ASSET_URL_RETRY_MS);
    expect(requests).toHaveLength(2);
    expect(store.resolve(id(SVG))).toBe("svg-url");
  });

  it("asks again for an alias invalidated while its first answer is on the way", async () => {
    const pending: (() => void)[] = [];
    let target = "one";
    const { store, requests, changes } = storeWith(() => {
      const current = answer({}, { logo: ready(target, `${target}-url`) });
      return new Promise<AssetUrlsAnswer>((resolve) => {
        pending.push(() => {
          resolve(current);
        });
      });
    });
    store.use(frame, [alias("logo")]);
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(1);
    target = "two";
    store.invalidate();
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(2);
    for (const finish of pending.splice(0)) finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.resolve(alias("logo"))).toBe("two-url");
    expect(changes).toHaveBeenCalled();
  });

  it("backs off when a refresh returns the same expiry (short lifetimes), still expiring on time", async () => {
    // A 60 s lifetime rounded up to the hour: inside the refresh window every answer repeats it.
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
    const { store, requests, changes } = storeWith(() =>
      Promise.resolve(
        answer({
          [A]: { status: "ready", assetId: A, mime: "image/png", url: "a-url", expiresAt },
        }),
      ),
    );
    store.use(frame, [id(A)]);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    // Without the backoff: one request every 2 s, 120 of them.
    expect(requests.length).toBeLessThanOrEqual(10);
    expect(store.resolve(id(A))).toBe("a-url");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(store.resolve(id(A))).toBeUndefined();
    expect(changes).toHaveBeenCalledTimes(2);
  });

  it("runs no timers while stopped and resumes on start", async () => {
    const { store, requests } = storeWith(signAll);
    store.stop();
    store.use(frame, [id(A)]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(requests).toHaveLength(0);
    store.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toEqual([{ ids: [A], aliases: [] }]);
  });
});

describe("asset URL response", () => {
  it("keeps an alias named __proto__ and skips malformed entries", () => {
    const parsed = AssetUrlsResponse.parse(
      JSON.parse(
        `{"ids":{"${A}":{"status":"forbidden"}},"aliases":{"__proto__":{"status":"not_found"},"bad":{"status":"weird"}}}`,
      ),
    );
    expect([...parsed.aliases]).toEqual([["__proto__", { status: "not_found" }]]);
    expect(parsed.ids.get(A)).toEqual({ status: "forbidden" });
  });
});
