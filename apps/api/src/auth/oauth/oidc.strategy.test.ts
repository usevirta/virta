import { describe, expect, it } from "vitest";
import { oidcIdentity } from "./oidc.strategy";

const claims = { iss: "https://id.example/", sub: "A1", email: "Ada@Example.com" };
describe("OIDC identity claims", () => {
  it.each([true, undefined])("preserves issuer and subject, with email_verified=%s", (verified) => {
    expect(oidcIdentity({ ...claims, email_verified: verified }, ["example.com"])).toEqual({
      issuer: claims.iss,
      subject: "A1",
      email: "ada@example.com",
    });
  });
  it.each([false, null, "true", 1])(
    "requires a boolean true for a present verification claim (%s)",
    (verified) => {
      expect(() => oidcIdentity({ ...claims, email_verified: verified }, [])).toThrow(/unverified/);
    },
  );
  it("requires a valid address and a stable subject", () => {
    expect(() => oidcIdentity({ ...claims, sub: "" }, [])).toThrow(/identity/);
    expect(() => oidcIdentity({ ...claims, email: "ada@" }, [])).toThrow(/email/);
  });
  it("matches complete domains only", () => {
    expect(() => oidcIdentity(claims, ["ample.com"])).toThrow(/domain/);
    expect(() => oidcIdentity({ ...claims, email: "a@sub.example.com" }, ["example.com"])).toThrow(
      /domain/,
    );
  });
});
