import { describe, expect, it } from "vitest";
import { name } from "./index";

describe("@virta/schema", () => {
  it("exposes its package name", () => {
    expect(name).toBe("@virta/schema");
  });
});
