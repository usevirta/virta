import type { IncomingMessage, ServerResponse } from "node:http";

/** Largest Dynamic Client Registration request body accepted, in bytes on the wire. */
export const MAX_REGISTRATION_BYTES = 8 * 1024;

/**
 * Reads a Dynamic Client Registration body before the app's JSON parser, refusing it as soon as
 * it passes `maxBytes` on the wire (with or without `Content-Length`). The parsed JSON is left
 * in `req.body`; the stream is then fully read, so the JSON parser leaves it alone.
 */
export function limitRegistrationBody(maxBytes: number) {
  return (
    req: IncomingMessage & { body?: unknown },
    res: ServerResponse,
    next: (error?: unknown) => void,
  ): void => {
    if (req.method !== "POST") {
      next();
      return;
    }
    const refuse = () => {
      res.writeHead(400, {
        "content-type": "application/json",
        "access-control-allow-origin": "*",
        "cache-control": "no-store",
        connection: "close",
      });
      res.end(
        JSON.stringify({
          error: "invalid_client_metadata",
          error_description: "Registration request too large or malformed",
        }),
      );
    };
    if (Number(req.headers["content-length"] ?? 0) > maxBytes) {
      req.resume();
      refuse();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let refused = false;
    req.on("data", (chunk: Buffer) => {
      if (refused) return;
      size += chunk.length;
      if (size > maxBytes) {
        refused = true;
        refuse();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (refused) return;
      const text = Buffer.concat(chunks).toString("utf8");
      try {
        req.body = text === "" ? undefined : (JSON.parse(text) as unknown);
      } catch {
        refuse();
        return;
      }
      next();
    });
    req.on("error", next);
  };
}
