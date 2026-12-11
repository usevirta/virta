/**
 * Object keys of the asset bucket (09 · Storage): `ws/<workspaceId>/<sha256>`. Keys are content
 * addressed, so the same file uploaded twice in a workspace is stored once.
 */

const SHA256_HEX = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Whether `value` is a lowercase hex SHA-256 digest. */
export function isSha256Hex(value: string): boolean {
  return SHA256_HEX.test(value);
}

/** Storage key of a workspace object; throws on a malformed workspace id or hash. */
export function assetStorageKey(workspaceId: string, sha256: string): string {
  if (!UUID.test(workspaceId)) throw new TypeError("workspaceId must be a lowercase UUID");
  if (!isSha256Hex(sha256)) throw new TypeError("sha256 must be 64 lowercase hex characters");
  return `ws/${workspaceId}/${sha256}`;
}

/**
 * Key a browser uploads one requested file to before the API verifies it and copies it to its
 * content-addressed key. Request-specific, so a failed verification can delete it without
 * touching bytes another upload stored.
 */
export function assetUploadKey(workspaceId: string, uploadId: string): string {
  if (!UUID.test(workspaceId)) throw new TypeError("workspaceId must be a lowercase UUID");
  if (!UUID.test(uploadId)) throw new TypeError("uploadId must be a lowercase UUID");
  return `uploads/${workspaceId}/${uploadId}`;
}

/** Hex digest as the base64 form S3 checksum headers use. */
export function sha256HexToBase64(sha256: string): string {
  if (!isSha256Hex(sha256)) throw new TypeError("sha256 must be 64 lowercase hex characters");
  return Buffer.from(sha256, "hex").toString("base64");
}

/** Base64 S3 checksum as a hex digest; undefined unless it is a full-object SHA-256. */
export function sha256Base64ToHex(checksum: string): string | undefined {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(checksum)) return undefined;
  return Buffer.from(checksum, "base64").toString("hex");
}
