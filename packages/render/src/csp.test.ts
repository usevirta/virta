import { describe, expect, it } from "vitest";
import { buildFrameCsp, normalizeImportOrigin, normalizeRenderOrigin } from "./csp";

/** Every source expression in the policy that names a host. */
function hostSources(policy: string): Set<string> {
  const sources = policy
    .split(";")
    .flatMap((directive) => directive.trim().split(/\s+/).slice(1))
    .filter((source) => !source.startsWith("'") && !source.endsWith(":"));
  return new Set(sources);
}

describe("buildFrameCsp", () => {
  it("contains only the render origin and the declared import domains", () => {
    const policy = buildFrameCsp({
      renderOrigin: "https://render.virta.test",
      importOrigins: ["https://unpkg.com", "https://cdn.example.com", "https://unpkg.com"],
    });
    expect(hostSources(policy)).toEqual(
      new Set(["https://render.virta.test", "https://cdn.example.com", "https://unpkg.com"]),
    );
    expect(policy).not.toMatch(/\*|'unsafe-eval'|'self'/);
  });

  it("restricts everything else", () => {
    const policy = buildFrameCsp({ renderOrigin: "https://render.virta.test", importOrigins: [] });
    expect(policy).toBe(
      [
        "default-src 'none'",
        "script-src https://render.virta.test 'unsafe-inline'",
        "style-src https://render.virta.test 'unsafe-inline'",
        "img-src https://render.virta.test data: blob:",
        "font-src https://render.virta.test data:",
        "media-src https://render.virta.test data: blob:",
        "connect-src https://render.virta.test",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
      ].join("; "),
    );
  });

  it("adds only frame-src when nested frames are enabled", () => {
    const input = {
      renderOrigin: "https://r.test",
      importOrigins: ["https://cdn.test"],
      importGrants: [{ origin: "https://assets.test", connect: true }],
    };
    const policy = buildFrameCsp(input);
    expect(buildFrameCsp({ ...input, allowFrames: false })).toBe(policy);
    expect(buildFrameCsp({ ...input, allowFrames: true })).toBe(
      `${policy}; frame-src blob: data: https:`,
    );
  });

  it("orders import origins stably", () => {
    const a = buildFrameCsp({
      renderOrigin: "https://r.test",
      importOrigins: ["https://b.test", "https://a.test"],
    });
    const b = buildFrameCsp({
      renderOrigin: "https://r.test",
      importOrigins: ["https://a.test", "https://b.test"],
    });
    expect(a).toBe(b);
  });
});

describe("normalizeImportOrigin", () => {
  it.each([
    ["https://cdn.example.com", "https://cdn.example.com"],
    ["https://CDN.Example.com/", "https://cdn.example.com"],
    ["https://cdn.example.com:8443", "https://cdn.example.com:8443"],
    ["https://cdn.example.com:443", "https://cdn.example.com"],
    [" https://unpkg.com ", "https://unpkg.com"],
  ])("accepts %s", (value, origin) => {
    expect(normalizeImportOrigin(value)).toBe(origin);
  });

  it.each([
    "http://cdn.example.com",
    "https://*.example.com",
    "*",
    "https://cdn.example.com/lib",
    "https://cdn.example.com?x=1",
    "https://user:pass@cdn.example.com",
    "https://cdn.example.com; script-src *",
    "https://a'b.com",
    "https://[::1]",
    "data:",
    "cdn.example.com",
    "",
  ])("rejects %s", (value) => {
    expect(normalizeImportOrigin(value)).toBeNull();
  });
});

describe("normalizeRenderOrigin", () => {
  it("accepts http for local development and https", () => {
    expect(normalizeRenderOrigin("http://localhost:3105")).toBe("http://localhost:3105");
    expect(normalizeRenderOrigin("https://render.virta.test/")).toBe("https://render.virta.test");
  });

  it("throws on anything that is not an origin", () => {
    expect(() => normalizeRenderOrigin("https://render.virta.test/x")).toThrow();
    expect(() => normalizeRenderOrigin("javascript:alert(1)")).toThrow();
  });
});
