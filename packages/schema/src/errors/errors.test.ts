import { describe, expect, it } from "vitest";
import {
  ConflictError,
  DomainError,
  LockedError,
  NotFoundError,
  OrphanedRefsError,
  RateLimitedError,
  ValidationError,
} from "./index";

describe("domain errors", () => {
  it("serializes code and message without details when none", () => {
    expect(new NotFoundError("no page").toBody()).toEqual({
      error: { code: "not_found", message: "no page" },
    });
  });

  it("carries holder and since for locked", () => {
    const body = new LockedError("user-1", "2026-10-06T10:00:00Z").toBody();
    expect(body.error.code).toBe("locked");
    expect(body.error.details).toEqual({ holder: "user-1", since: "2026-10-06T10:00:00Z" });
  });

  it("carries the ref list for orphaned_refs", () => {
    expect(new OrphanedRefsError(["a", "b"]).toBody().error.details).toEqual({ refs: ["a", "b"] });
  });

  it("carries the retry delay for rate_limited", () => {
    const body = new RateLimitedError(42).toBody();
    expect(body.error.code).toBe("rate_limited");
    expect(body.error.details).toEqual({ retryAfterSeconds: 42 });
  });

  it("carries issues for validation", () => {
    const err = new ValidationError([{ path: ["name"], code: "too_small", message: "x" }]);
    expect(err.toBody().error.details).toEqual({
      issues: [{ path: ["name"], code: "too_small", message: "x" }],
    });
  });

  it("keeps instanceof and names", () => {
    const err = new ConflictError("dup");
    expect(err).toBeInstanceOf(DomainError);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("ConflictError");
  });
});
