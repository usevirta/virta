import {
  ConflictError,
  ForbiddenError,
  LockedError,
  NotFoundError,
  OrphanedRefsError,
  RateLimitedError,
  UnauthenticatedError,
} from "@virta/schema/errors";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  RESOURCE_DOMAIN_ERROR,
  resourceError,
  toErrorPayload,
  toolError,
  validationError,
} from "./errors";
import { writeLog } from "./log";

vi.mock("./log", () => ({ writeLog: vi.fn() }));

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
    vi.mocked(writeLog).mockClear();
    const result = toolError(new Error("secret detail\n    at secret detail"), "project.get");
    expect(result.structuredContent).toEqual({
      code: "internal",
      message: "Internal error",
    });
    expect(JSON.stringify(result)).not.toContain("secret detail");
    expect(vi.mocked(writeLog).mock.calls[0]?.[0]).toMatchObject({
      level: "error",
      message: "Internal MCP error",
      tool: "project.get",
    });
    expect(vi.mocked(writeLog).mock.calls[0]?.[0].stack).toContain("errors.test.ts");
    expect(toErrorPayload("boom")).toEqual({ code: "internal", message: "Internal error" });
    expect(writeLog).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(vi.mocked(writeLog).mock.calls)).not.toMatch(/secret detail|boom/);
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

describe("resource read errors", () => {
  const uri = "virta://projects/p1";

  it("a missing resource is the protocol's not found, its data exactly the uri", () => {
    const error = resourceError(new NotFoundError("Project not found"), uri);
    expect(error).toMatchObject({ code: -32602, data: { uri } });
    expect(Object.keys(error.data as object)).toEqual(["uri"]);
  });

  it("other domain errors carry the tool error payload", () => {
    expect(resourceError(new ForbiddenError("No access"), uri)).toMatchObject({
      code: RESOURCE_DOMAIN_ERROR,
      data: { code: "forbidden", message: "No access" },
    });
    expect(resourceError(new RateLimitedError(3), uri)).toMatchObject({
      code: RESOURCE_DOMAIN_ERROR,
      data: { code: "rate_limited", retryAfterSeconds: 3 },
    });
    expect(
      resourceError(
        validationError(z.object({ id: z.uuid() }).safeParse({}).error as z.ZodError),
        uri,
      ),
    ).toMatchObject({ code: -32602, data: { code: "validation" } });
  });

  it("unknown failures are internal without their message", () => {
    vi.mocked(writeLog).mockClear();
    const error = resourceError(new Error("db password hunter2"), uri);
    expect(error).toMatchObject({ code: -32603, message: "Internal error" });
    expect(JSON.stringify(error.data)).not.toContain("hunter2");
    expect(writeLog).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(writeLog).mock.calls)).not.toContain("hunter2");
  });
});
