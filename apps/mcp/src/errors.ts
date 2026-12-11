import { DomainError, ValidationError, type DomainErrorCode } from "@virta/schema/errors";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { z } from "zod";

type ErrorFields = { message: string };

/**
 * Structured payload of a failed tool call (12 · Errors), sent as `structuredContent` of a tool
 * result with `isError: true` and, as JSON, in its text content for clients that only read text.
 */
export type ToolErrorPayload =
  | ({ code: "locked"; holder: string; since: string } & ErrorFields)
  | ({ code: "orphaned_refs"; refs: string[] } & ErrorFields)
  | ({
      code: "validation";
      issues: { path: (string | number)[]; code: string; message: string }[];
    } & ErrorFields)
  | ({ code: "rate_limited"; retryAfterSeconds: number } & ErrorFields)
  | ({ code: "conflict" } & ErrorFields & Record<string, unknown>)
  | ({
      code: Exclude<
        DomainErrorCode,
        "locked" | "orphaned_refs" | "validation" | "rate_limited" | "conflict"
      >;
    } & ErrorFields)
  | ({ code: "internal" } & ErrorFields);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Flattens a domain error into its payload: the code, the message and the documented fields. */
export function toErrorPayload(error: unknown): ToolErrorPayload {
  if (!(error instanceof DomainError)) {
    // Unknown failures never leak their message to the client.
    return { code: "internal", message: "Internal error" };
  }
  const details = isRecord(error.details) ? error.details : {};
  return { ...details, code: error.code, message: error.message } as ToolErrorPayload;
}

/** The tool result for a failure; the SDK sends it as a normal result the agent can act on. */
export function toolError(error: unknown): CallToolResult {
  const payload = toErrorPayload(error);
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

/** Converts zod issues to a `validation` error carrying their paths. */
export function validationError(error: z.ZodError): ValidationError {
  return new ValidationError(
    error.issues.map((issue) => ({
      path: issue.path.map((segment) => (typeof segment === "symbol" ? String(segment) : segment)),
      code: issue.code,
      message: issue.message,
    })),
  );
}
