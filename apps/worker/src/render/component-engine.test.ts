import fs from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { componentEngine } from "./component-engine";

it("bundles the frame engine once when a source worker has no prebuilt engine", async () => {
  const read = vi
    .spyOn(fs, "readFile")
    .mockRejectedValueOnce(Object.assign(new Error(), { code: "ENOENT" }));
  try {
    const first = componentEngine();
    expect(componentEngine()).toBe(first);
    expect(await first).toContain("VirtaComponents");
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    read.mockRestore();
  }
});
