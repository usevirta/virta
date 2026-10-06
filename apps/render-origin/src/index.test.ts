import { describe, expect, it } from "vitest";
import { name } from "./index";

describe("@virta/render-origin", () => {
  it("exposes its package name", () => {
    expect(name).toBe("@virta/render-origin");
  });
});
