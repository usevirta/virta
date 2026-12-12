import { createHash } from "node:crypto";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { z } from "zod";
import { OAuthProtocolError } from "./oauth-errors";

/**
 * OAuth Client ID Metadata Documents (MCP authorization, client registration): a client's id is
 * the HTTPS URL of a JSON document describing it. The document is fetched on demand, only from
 * public addresses, without redirects, with a size and time limit, and cached for a few minutes.
 */
export type ClientMetadata = { clientId: string; clientName: string; redirectUris: string[] };

export interface ClientMetadataResolver {
  /** Throws `OAuthProtocolError("invalid_client")` when the client cannot be resolved. */
  resolve(clientId: string): Promise<ClientMetadata>;
}

export const CLIENT_METADATA_RESOLVER = Symbol("CLIENT_METADATA_RESOLVER");

const MAX_DOCUMENT_BYTES = 16 * 1024;
const FETCH_TIMEOUT_MS = 5000;
const CACHE_TTL_SECONDS = 300;
const CLIENT_ID_MAX_LENGTH = 2048;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Whether a URL is a usable client id: https, a path, no fragment, query or credentials. */
export function isClientIdUrl(value: string): boolean {
  if (value.length > CLIENT_ID_MAX_LENGTH) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.pathname !== "/" &&
    url.hash === "" &&
    !value.includes("#") &&
    url.username === "" &&
    url.password === "" &&
    url.href === value
  );
}

/** Redirect URIs are HTTPS, or HTTP on a loopback host (native clients), never with a fragment. */
export function isAllowedRedirectUri(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash !== "" || value.includes("#") || url.username !== "" || url.password !== "") {
    return false;
  }
  return url.protocol === "https:" || (url.protocol === "http:" && isLoopbackUrl(url));
}

export function isLoopbackUrl(url: URL): boolean {
  return LOOPBACK_HOSTS.has(url.hostname);
}

const MetadataDocument = z.object({
  client_id: z.string(),
  client_name: z.string().trim().min(1).max(120),
  redirect_uris: z.array(z.string().refine(isAllowedRedirectUri)).min(1).max(20),
  // Only public clients: anything else needs authentication this server does not offer.
  token_endpoint_auth_method: z.literal("none").optional(),
  grant_types: z
    .array(z.string())
    .refine((types) => types.includes("authorization_code"))
    .optional(),
  response_types: z
    .array(z.string())
    .refine((types) => types.includes("code"))
    .optional(),
});

// Addresses a metadata fetch must never reach: private, loopback, link-local, shared, reserved,
// documentation and multicast ranges (server-side request forgery). IPv4-mapped IPv6 addresses
// are checked against the IPv4 ranges by the block list itself.
const BLOCKED = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  BLOCKED.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["100::", 64],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  BLOCKED.addSubnet(network, prefix, "ipv6");
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  return !BLOCKED.check(address, family === 4 ? "ipv4" : "ipv6");
}

/** DNS resolution for the fetch: fails unless every address of the host is public. */
const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { family: options.family, all: true }, (error, addresses) => {
    if (error) {
      callback(error, "", 0);
      return;
    }
    const list = addresses;
    if (list.length === 0 || !list.every((entry) => isPublicAddress(entry.address))) {
      callback(new Error(`Refusing to fetch from ${hostname}: not a public address`), "", 0);
      return;
    }
    if (options.all === true) {
      (callback as unknown as (error: null, addresses: LookupAddress[]) => void)(null, list);
      return;
    }
    const [first] = list;
    if (!first) return;
    callback(null, first.address, first.family);
  });
};

export type FetchJsonOptions = {
  /** One deadline for the whole fetch: lookup, connection, headers and body. */
  deadlineMs?: number;
  maxBytes?: number;
  /** Replaced only in tests (plain HTTP to a local server). */
  request?: typeof request;
  isAllowedAddress?: (address: string) => boolean;
};

/** Fetches a small JSON document over HTTPS from a public address; no redirects. */
export function fetchPublicJson(url: string, options: FetchJsonOptions = {}): Promise<unknown> {
  const deadlineMs = options.deadlineMs ?? FETCH_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_DOCUMENT_BYTES;
  const allowed = options.isAllowedAddress ?? isPublicAddress;
  // Literal addresses never reach the lookup: check them here.
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) !== 0 && !allowed(host)) {
    return Promise.reject(new Error(`Refusing to fetch from ${host}: not a public address`));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error: Error | null, value?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      if (error) {
        req.destroy();
        reject(error);
      } else {
        resolve(value);
      }
    };
    const req = (options.request ?? request)(
      url,
      {
        method: "GET",
        ...(options.isAllowedAddress ? {} : { lookup: publicOnlyLookup }),
        headers: { accept: "application/json" },
      },
      (res) => {
        if (res.statusCode !== 200) {
          // Nothing of an error answer is read: the connection is dropped at once.
          res.destroy();
          finish(new Error(`Metadata document answered ${String(res.statusCode)}`));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            res.destroy();
            finish(new Error("Metadata document too large"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          try {
            finish(null, JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch (error) {
            finish(error instanceof Error ? error : new Error(String(error)));
          }
        });
        res.on("error", (error) => finish(error));
      },
    );
    const deadline = setTimeout(() => {
      finish(new Error("Metadata document fetch timed out"));
    }, deadlineMs);
    req.on("error", (error) => finish(error));
    req.end();
  });
}

/** Validates a fetched document against the URL it was fetched from. */
export function parseClientMetadata(clientId: string, document: unknown): ClientMetadata {
  const parsed = MetadataDocument.safeParse(document);
  if (!parsed.success || parsed.data.client_id !== clientId) {
    throw new OAuthProtocolError("invalid_client", "Invalid client metadata document");
  }
  return {
    clientId,
    clientName: parsed.data.client_name,
    redirectUris: parsed.data.redirect_uris,
  };
}

export interface MetadataCache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>;
}

export function createClientMetadataResolver(
  cache: MetadataCache,
  fetchDocument: (url: string) => Promise<unknown> = fetchPublicJson,
): ClientMetadataResolver {
  return {
    async resolve(clientId) {
      if (!isClientIdUrl(clientId)) {
        throw new OAuthProtocolError("invalid_client", "client_id must be an HTTPS metadata URL");
      }
      const key = `oauth:client-metadata:${createHash("sha256").update(clientId).digest("hex")}`;
      const cached = await cache.get(key);
      if (cached !== null) return parseClientMetadata(clientId, JSON.parse(cached));
      let document: unknown;
      try {
        document = await fetchDocument(clientId);
      } catch {
        throw new OAuthProtocolError("invalid_client", "Client metadata document unavailable");
      }
      const metadata = parseClientMetadata(clientId, document);
      await cache.set(key, JSON.stringify(document), "EX", CACHE_TTL_SECONDS);
      return metadata;
    },
  };
}
