import { get } from "node:https";
import { isIP } from "node:net";
import { publicOnlyLookup } from "@virta/schema/public-address";
import type { IncomingMessage } from "node:http";

/** One allowance per capture, shared by render resources, nested frames and every redirect hop. */
export class RenderBudget {
  private requests = 256;
  private bytes = 64 * 1024 * 1024;

  takeRequest() {
    return --this.requests >= 0;
  }

  takeBytes(size: number) {
    this.bytes -= size;
    return this.bytes >= 0;
  }
}

/**
 * Fetch a single hop without browser credentials. IP literals bypass Node's lookup hook, so
 * require a hostname and resolve it only as part of opening the connection. Leave redirects
 * to Chromium. Its proxy blocks any hop that Playwright does not route back through the host.
 */
export async function publicFetch(raw: string, budget: RenderBudget, signal: AbortSignal) {
  const url = new URL(raw);
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    isIP(url.hostname.replace(/^\[|\]$/g, ""))
  )
    throw new Error("Expected a public HTTPS hostname");

  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    get(url, { agent: false, lookup: publicOnlyLookup, signal }, resolve).on("error", reject);
  });
  const headers: Record<string, string> = {};
  for (const name of ["content-type", "location", "content-security-policy", "x-frame-options"]) {
    const value = response.headers[name];
    if (typeof value === "string") headers[name] = value;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of response) {
    if (!Buffer.isBuffer(chunk) || !budget.takeBytes(chunk.length))
      throw new Error("Thumbnail resource budget exceeded");
    chunks.push(chunk);
  }
  return { status: response.statusCode, headers, body: Buffer.concat(chunks) };
}
