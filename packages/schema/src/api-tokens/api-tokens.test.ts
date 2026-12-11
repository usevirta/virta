import { describe, expect, it } from "vitest";
import { API_TOKEN_PREFIX_LENGTH, apiTokenPrefix, generateApiToken, hashApiToken } from "./index";

describe("API tokens", () => {
  it("generates a prefixed high-entropy secret with its stored prefix and digest", () => {
    const token = generateApiToken();
    expect(token.secret).toMatch(/^vrt_[A-Za-z0-9_-]{43}$/);
    expect(token.prefix).toBe(token.secret.slice(0, API_TOKEN_PREFIX_LENGTH));
    expect(token.prefix).toHaveLength(12);
    expect(token.hash).toBe(hashApiToken(token.secret));
    expect(token.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(generateApiToken().secret).not.toBe(token.secret);
  });

  it("reads the prefix of well-formed tokens only", () => {
    const { secret, prefix } = generateApiToken();
    expect(apiTokenPrefix(secret)).toBe(prefix);
    expect(apiTokenPrefix(`${secret}x`)).toBeNull();
    expect(apiTokenPrefix(secret.replace("vrt_", "xyz_"))).toBeNull();
    expect(apiTokenPrefix("")).toBeNull();
  });
});
