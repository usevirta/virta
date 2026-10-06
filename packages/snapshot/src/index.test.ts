import { describe, expect, it } from "vitest";
import { name } from "./index";

describe("@virta/snapshot", () => {
  it("exposes its package name", () => {
    expect(name).toBe("@virta/snapshot");
  });
});
