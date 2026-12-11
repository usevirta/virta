import {
  ConflictError,
  ForbiddenError,
  LockedError,
  NotFoundError,
  OrphanedRefsError,
  RateLimitedError,
  UnauthenticatedError,
} from "@virta/schema/errors";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { toErrorPayload, toolError, validationError } from "./errors";

describe("tool error payloads", () => {
  it("locked carries the holder and since when", () => {
    expect(toErrorPayload(new LockedError("agent:t1", "2026-12-12T09:00:00.000Z"))).toEqual({
      code: "locked",
      message: "Locked by another actor",
      holder: "agent:t1",
      since: "2026-12-12T09:00:00.000Z",
    });
  });

  it("orphaned_refs carries the list of references", () => {
    expect(toErrorPayload(new OrphanedRefsError(["comment:c1"]))).toEqual({
      code: "orphaned_refs",
      message: "Operation would orphan references",
      refs: ["comment:c1"],
    });
  });

  it("validation carries the issues with their paths", () => {
    const parsed = z.object({ pages: z.array(z.object({ html: z.string() })) }).safeParse({
      pages: [{ html: 1 }],
    });
    if (parsed.success) throw new Error("expected a failure");
    expect(toErrorPayload(validationError(parsed.error))).toEqual({
      code: "validation",
      message: "Validation failed",
      issues: [
        { path: ["pages", 0, "html"], code: "invalid_type", message: expect.any(String) as string },
      ],
    });
  });

  it("conflict keeps its details next to the code", () => {
    expect(toErrorPayload(new ConflictError("Base version is stale", { baseVersion: 3 }))).toEqual({
      code: "conflict",
      message: "Base version is stale",
      baseVersion: 3,
    });
  });

  it("forbidden, not_found and unauthenticated carry code and message only", () => {
    expect(toErrorPayload(new ForbiddenError())).toEqual({
      code: "forbidden",
      message: "Not allowed",
    });
    expect(toErrorPayload(new NotFoundError())).toEqual({
      code: "not_found",
      message: "Not found",
    });
    expect(toErrorPayload(new UnauthenticatedError())).toEqual({
      code: "unauthenticated",
      message: "Authentication required",
    });
  });

  it("rate_limited carries the wait in seconds", () => {
    expect(toErrorPayload(new RateLimitedError(12))).toEqual({
      code: "rate_limited",
      message: "Too many requests",
      retryAfterSeconds: 12,
    });
  });

  it("anything else is internal without leaking its message", () => {
    expect(toErrorPayload(new Error("secret detail"))).toEqual({
      code: "internal",
      message: "Internal error",
    });
    expect(toErrorPayload("boom")).toEqual({ code: "internal", message: "Internal error" });
  });

  it("builds a tool result flagged as an error with the payload as structured and text content", () => {
    const result = toolError(new NotFoundError("No such page"));
    expect(result).toEqual({
      isError: true,
      content: [{ type: "text", text: '{"code":"not_found","message":"No such page"}' }],
      structuredContent: { code: "not_found", message: "No such page" },
    });
  });
});
