import {
  ProtocolError,
  ProtocolErrorCode,
  ResourceNotFoundError,
  type CallToolResult,
} from "@modelcontextprotocol/server";
import { DomainError, ValidationError, type DomainErrorCode } from "@virta/schema/errors";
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

/** JSON-RPC code of a failed resource request other than not found or invalid arguments. */
export const RESOURCE_DOMAIN_ERROR = -32001;

/**
 * The JSON-RPC error of a failed resource request (`resources/read`, `resources/list`). The
 * mapping, by domain code:
 * - `not_found`: the protocol's resource-not-found error, -32602 with data exactly `{ uri }`
 *   (see `resourceError`);
 * - `validation`: -32602 (invalid params), the request's arguments cannot be served as given
 *   (a bad cursor, a result over the size budget); data is the tool-error payload;
 * - `internal`: -32603 with a generic message, never the failure's own;
 * - every other code (`unauthenticated`, `forbidden`, `rate_limited`, ...): -32001, data the
 *   tool-error payload.
 */
export function protocolError(error: unknown): ProtocolError {
  const payload = toErrorPayload(error);
  if (payload.code === "internal") {
    return new ProtocolError(ProtocolErrorCode.InternalError, payload.message, payload);
  }
  const code =
    payload.code === "validation" ? ProtocolErrorCode.InvalidParams : RESOURCE_DOMAIN_ERROR;
  return new ProtocolError(code, payload.message, payload);
}

/** The JSON-RPC error of a failed read of `uri` (see `protocolError` for the mapping). */
export function resourceError(error: unknown, uri: string): ProtocolError {
  const payload = toErrorPayload(error);
  if (payload.code === "not_found") return new ResourceNotFoundError(uri, payload.message);
  return protocolError(error);
}
