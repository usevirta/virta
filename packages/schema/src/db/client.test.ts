import { describe, expect, it, vi } from "vitest";
import { createDb } from "./client";

describe("createDb", () => {
  it("handles errors of idle connections instead of raising an uncaught exception", async () => {
    const onIdleError = vi.fn();
    const db = createDb("postgres://localhost:1/none", { onIdleError });
    const error = new Error("terminating connection due to administrator command");
    expect(db.$client.emit("error", error)).toBe(true);
    expect(onIdleError).toHaveBeenCalledWith(error);
    await db.$client.end();
  });

  it("logs idle connection errors by default", async () => {
    const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const db = createDb("postgres://localhost:1/none");
    expect(() => db.$client.emit("error", new Error("connection terminated"))).not.toThrow();
    expect(write).toHaveBeenCalledWith(expect.stringContaining('"level":"warn"'));
    write.mockRestore();
    await db.$client.end();
  });
});
