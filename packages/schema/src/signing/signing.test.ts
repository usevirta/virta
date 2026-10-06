import { describe, expect, it } from "vitest";
import {
  canonicalAssetString,
  DEFAULT_MAX_ASSET_URL_TTL_SECONDS,
  signAsset,
  signAssetUrl,
  verifyAsset,
  type SignedAssetQuery,
  type SigningKeyring,
} from "./index";

const ASSET = "6f9619ff-8b86-4011-b42d-00c04fc964ff";
const WS = "0b1c2d3e-4f50-4617-8a9b-0c1d2e3f4a5b";
const OTHER = "1b1c2d3e-4f50-4617-8a9b-0c1d2e3f4a5b";
const NOW = 1_800_000_000_000;
const current = { kid: "k2", secret: "s".repeat(32) };
const previous = { kid: "k1", secret: "p".repeat(32) };
const keyring: SigningKeyring = { current, previous: [previous] };
const exp = NOW / 1000 + 3600;

function signed(overrides: Partial<SignedAssetQuery> = {}): SignedAssetQuery {
  return { ...signAsset({ assetId: ASSET, workspaceId: WS, exp }, current), ...overrides };
}

describe("asset URL signing", () => {
  it("binds key id, asset, workspace and expiry in a versioned canonical string", () => {
    expect(canonicalAssetString({ assetId: ASSET, workspaceId: WS, exp: 5 }, "k2")).toBe(
      `virta-asset-v1|k2|${ASSET}|${WS}|5`,
    );
  });

  it("accepts a fresh signature from the current key", () => {
    expect(verifyAsset(ASSET, signed(), { keyring, now: NOW })).toEqual({ ok: true });
  });

  it("accepts signatures from a previous key during rotation", () => {
    const query = signAsset({ assetId: ASSET, workspaceId: WS, exp }, previous);
    expect(verifyAsset(ASSET, query, { keyring, now: NOW })).toEqual({ ok: true });
  });

  it.each([
    ["another asset", () => verifyAsset(OTHER, signed(), { keyring, now: NOW }), "bad_signature"],
    [
      "another workspace",
      () => verifyAsset(ASSET, signed({ ws: OTHER }), { keyring, now: NOW }),
      "bad_signature",
    ],
    [
      "a later expiry",
      () => verifyAsset(ASSET, signed({ exp: String(exp + 1) }), { keyring, now: NOW }),
      "bad_signature",
    ],
    [
      "a swapped key id",
      () => verifyAsset(ASSET, signed({ kid: "k1" }), { keyring, now: NOW }),
      "bad_signature",
    ],
    [
      "an unknown key id",
      () => verifyAsset(ASSET, signed({ kid: "k9" }), { keyring, now: NOW }),
      "unknown_key",
    ],
    [
      "a truncated signature",
      () => verifyAsset(ASSET, signed({ sig: "abc" }), { keyring, now: NOW }),
      "malformed",
    ],
    [
      "a non-numeric expiry",
      () => verifyAsset(ASSET, signed({ exp: "1e10" }), { keyring, now: NOW }),
      "malformed",
    ],
    ["an expired URL", () => verifyAsset(ASSET, signed(), { keyring, now: exp * 1000 }), "expired"],
  ])("rejects %s", (_label, run, reason) => {
    expect(run()).toEqual({ ok: false, reason });
  });

  it("rejects a validly signed expiry beyond the maximum TTL", () => {
    const far = NOW / 1000 + DEFAULT_MAX_ASSET_URL_TTL_SECONDS + 1;
    const query = signAsset({ assetId: ASSET, workspaceId: WS, exp: far }, current);
    expect(verifyAsset(ASSET, query, { keyring, now: NOW })).toEqual({
      ok: false,
      reason: "too_far",
    });
    expect(verifyAsset(ASSET, query, { keyring, now: NOW, maxTtlSeconds: 8 * 86400 })).toEqual({
      ok: true,
    });
  });

  it("builds a full URL on the render origin", () => {
    const url = new URL(
      signAssetUrl({
        baseUrl: "https://render.example.com",
        assetId: ASSET,
        workspaceId: WS,
        key: current,
        ttlSeconds: 60,
        now: NOW,
      }),
    );
    expect(url.origin + url.pathname).toBe(`https://render.example.com/a/${ASSET}`);
    const query = Object.fromEntries(url.searchParams) as SignedAssetQuery;
    expect(query.exp).toBe(String(NOW / 1000 + 60));
    expect(verifyAsset(ASSET, query, { keyring, now: NOW })).toEqual({ ok: true });
  });

  it("refuses weak keys", () => {
    expect(() =>
      signAsset({ assetId: ASSET, workspaceId: WS, exp }, { kid: "k", secret: "short" }),
    ).toThrow();
    expect(() =>
      signAsset(
        { assetId: ASSET, workspaceId: WS, exp },
        { kid: "bad kid", secret: current.secret },
      ),
    ).toThrow();
  });
});
