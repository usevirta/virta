import "reflect-metadata";
import { shareTtl } from "@virta/schema/db";
import { describe, expect, it } from "vitest";
import { CreateLink, OpenLink, encodePassword, matchesPassword } from "./share-links.service";

describe("share links", () => {
  it("caps sliding grants at link expiry", () => {
    expect(shareTtl(null)).toBe(3600);
    expect(shareTtl(new Date(7200000), 0)).toBe(3600);
    expect(shareTtl(new Date(7200000), 7194500)).toBe(5);
    expect(shareTtl(new Date(1000), 1000)).toBe(0);
  });
  it("accepts passwords of eight characters or more", () => {
    expect(CreateLink.safeParse({ permission: "view", password: "1234567" }).success).toBe(false);
    expect(CreateLink.safeParse({ permission: "view", password: "12345678" }).success).toBe(true);
  });
  it("salts identical passwords independently and rejects a different secret", async () => {
    const encoded = await encodePassword("sample secret");
    expect(encoded).not.toContain("sample secret");
    expect(encoded).not.toBe(await encodePassword("sample secret"));
    expect(await matchesPassword("sample secret", encoded)).toBe(true);
    expect(await matchesPassword("wrong", encoded)).toBe(false);
  });
  it("defaults comment links to sign-in and rejects unsupported capabilities", () => {
    expect(CreateLink.parse({ permission: "comment" }).allowAnonymous).toBe(false);
    for (const input of [
      { permission: "edit" },
      { permission: "view", days: -1 },
      { permission: "view", projectId: "untrusted" },
    ])
      expect(CreateLink.safeParse(input).success).toBe(false);
    expect(OpenLink.safeParse({ token: "x".repeat(43), name: "   " }).success).toBe(false);
  });
});
