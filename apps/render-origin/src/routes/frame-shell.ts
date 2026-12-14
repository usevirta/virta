import { FRAME_SHELL_HTML } from "@virta/render/frame-shell";
import { BASE_HEADERS, sendError } from "../http";
import type { IncomingMessage, ServerResponse } from "node:http";

/** GET and HEAD /frame-shell. Keep a cached iframe response out of top-level navigations. */
export function handleFrameShell(req: IncomingMessage, res: ServerResponse, policy: string): void {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendError(res, 405, "validation", "Method not allowed", { allow: "GET, HEAD" });
    return;
  }
  if (req.headers["sec-fetch-dest"] === "document") {
    sendError(res, 404, "not_found", "Not found");
    return;
  }
  res.writeHead(200, {
    ...BASE_HEADERS,
    "content-type": "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(FRAME_SHELL_HTML),
    "content-security-policy": policy,
    "cache-control": "public, max-age=60",
    vary: "Sec-Fetch-Dest",
  });
  res.end(req.method === "HEAD" ? undefined : FRAME_SHELL_HTML);
}
