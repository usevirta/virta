import { describe, expect, it, vi } from "vitest";
import { handleAssetAliasEvent } from "./asset-alias-events";
import { createAssetUrlStore, namedAliases, type AssetUrlsAnswer } from "./useAssetResolver";

describe("handleAssetAliasEvent", () => {
  it("invalidates the aliases an alias event names", () => {
    const invalidate = vi.fn();
    handleAssetAliasEvent({ type: "asset_aliases", aliases: ["logo", "hero"] }, invalidate);
    expect(invalidate).toHaveBeenCalledExactlyOnceWith(["logo", "hero"]);
  });

  it("invalidates every alias after a reconnection", () => {
    const invalidate = vi.fn();
    handleAssetAliasEvent({ type: "resync" }, invalidate);
    expect(invalidate).toHaveBeenCalledExactlyOnceWith();
  });

  it("makes the store ask again for the named aliases only", async () => {
    vi.useFakeTimers();
    try {
      let target = "a";
      const fetchUrls = vi.fn((request: { ids: string[]; aliases: string[] }) => {
        const answer: AssetUrlsAnswer = { ids: new Map(), aliases: new Map() };
        for (const alias of request.aliases) {
          answer.aliases.set(alias, {
            status: "ready",
            assetId: `${alias}-${target}`,
            mime: "image/png",
            url: `https://origin.test/${alias}-${target}`,
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          });
        }
        return Promise.resolve(answer);
      });
      const store = createAssetUrlStore({ fetchUrls });
      const consumer = {};
      const logo = { kind: "alias", alias: "logo" } as const;
      const hero = { kind: "alias", alias: "hero" } as const;
      store.use(consumer, [logo, hero]);
      await vi.advanceTimersByTimeAsync(0);
      expect(store.resolve(logo)).toBe("https://origin.test/logo-a");

      target = "b";
      handleAssetAliasEvent({ type: "asset_aliases", aliases: ["logo"] }, (aliases) => {
        store.invalidate(aliases === undefined ? undefined : namedAliases(aliases));
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchUrls).toHaveBeenLastCalledWith({ ids: [], aliases: ["logo"] });
      expect(store.resolve(logo)).toBe("https://origin.test/logo-b");
      expect(store.resolve(hero)).toBe("https://origin.test/hero-a");
      store.release(consumer);
      store.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
