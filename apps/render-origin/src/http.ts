import type { ErrorBody } from "@virta/schema/errors";
import type { OutgoingHttpHeaders, ServerResponse } from "node:http";

/** One year: the longest max-age worth sending; used for content-addressed responses. */
export const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

/**
 * Headers on every response. Frames have an opaque origin and send `Origin: null`, so CORS is
 * open; nothing on this origin is credentialed. Resources may be embedded cross-origin.
 */
export const BASE_HEADERS: OutgoingHttpHeaders = {
  "access-control-allow-origin": "*",
  "cross-origin-resource-policy": "cross-origin",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

/** Fixed error bodies: request input is never reflected in a response. */
export function sendError(
  res: ServerResponse,
  status: number,
  code: ErrorBody["error"]["code"],
  message: string,
  headers: OutgoingHttpHeaders = {},
): void {
  const body: ErrorBody = { error: { code, message } };
  res.writeHead(status, {
    ...BASE_HEADERS,
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; sandbox",
    ...headers,
  });
  res.end(JSON.stringify(body));
}

export type LogEntry = { level: "info" | "warn" | "error"; message: string } & Record<
  string,
  unknown
>;

export function writeLog(entry: LogEntry): void {
  const { level, message, ...rest } = entry;
  process.stderr.write(
    `${JSON.stringify({ level, time: new Date().toISOString(), message, ...rest })}\n`,
  );
}
