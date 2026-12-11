import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ASSET_VARIANTS,
  assetStorageKey,
  assetVariantKey,
  assetUploadKey,
  isSha256Hex,
  sha256Base64ToHex,
  sha256HexToBase64,
} from "./keys";

const workspaceId = "0b8c6f1e-2d3a-4c5b-8e9f-1a2b3c4d5e6f";
const hash = createHash("sha256").update("virta").digest("hex");

describe("assetStorageKey", () => {
  it("builds ws/<workspaceId>/<sha256>", () => {
    expect(assetStorageKey(workspaceId, hash)).toBe(`ws/${workspaceId}/${hash}`);
  });

  it("rejects hashes that are not 64 lowercase hex characters", () => {
    for (const bad of [
      "",
      hash.slice(1),
      `${hash}0`,
      hash.toUpperCase(),
      `${hash.slice(0, 63)}g`,
      "../../etc/passwd",
      `${hash.slice(0, 62)}/x`,
    ]) {
      expect(() => assetStorageKey(workspaceId, bad)).toThrow(TypeError);
      expect(isSha256Hex(bad)).toBe(false);
    }
  });

  it("rejects malformed workspace ids", () => {
    expect(() => assetStorageKey("ws/../other", hash)).toThrow(TypeError);
    expect(() => assetStorageKey(workspaceId.toUpperCase(), hash)).toThrow(TypeError);
  });
});

describe("assetVariantKey", () => {
  it("derives ws/<workspaceId>/<sha256>/v/<variant>", () => {
    expect(ASSET_VARIANTS.map((variant) => assetVariantKey(workspaceId, hash, variant))).toEqual([
      `ws/${workspaceId}/${hash}/v/256`,
      `ws/${workspaceId}/${hash}/v/1024`,
      `ws/${workspaceId}/${hash}/v/webp`,
    ]);
    expect(() => assetVariantKey(workspaceId, "x", "256")).toThrow(TypeError);
  });
});

describe("assetUploadKey", () => {
  it("builds a request-specific staging key", () => {
    const uploadId = "6f9619ff-8b86-4011-b42d-00c04fc96401";
    expect(assetUploadKey(workspaceId, uploadId)).toBe(`uploads/${workspaceId}/${uploadId}`);
    expect(() => assetUploadKey(workspaceId, "../x")).toThrow(TypeError);
  });
});

describe("checksum encoding", () => {
  it("round-trips between hex and the base64 S3 checksum form", () => {
    const base64 = createHash("sha256").update("virta").digest("base64");
    expect(sha256HexToBase64(hash)).toBe(base64);
    expect(sha256Base64ToHex(base64)).toBe(hash);
  });

  it("ignores composite (multipart) checksums", () => {
    expect(sha256Base64ToHex(`${sha256HexToBase64(hash)}-3`)).toBeUndefined();
  });
});
