import { get } from "node:https";
import { isIP } from "node:net";
import { isPublicAddress, publicOnlyLookup } from "@virta/schema/public-address";
import { invalid } from "../tools/write/common";

export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
/** Resolve once and connect to that public address; TLS still authenticates the requested host. */
export async function downloadAsset(
  raw: string,
  mime: string,
  signal: AbortSignal,
): Promise<Buffer> {
  const url = new URL(raw);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    (isIP(host) && !isPublicAddress(host))
  )
    throw invalid("Expected a public HTTPS URL");
  return new Promise((resolve, reject) => {
    const req = get(
      url,
      {
        agent: false,

        lookup: publicOnlyLookup,
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      },
      (res) => {
        if (
          res.statusCode !== 200 ||
          res.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== mime
        ) {
          res.destroy();
          reject(invalid("URL must serve the declared media type without redirects"));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("error", () => reject(invalid("Incomplete asset download")));
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_UPLOAD_BYTES) {
            res.destroy();
            reject(invalid("Asset too large"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => resolve(Buffer.concat(chunks, size)));
      },
    );
    req.on("error", () => reject(invalid("Could not retrieve asset")));
  });
}
