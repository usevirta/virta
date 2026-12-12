import { BlockList, isIP } from "node:net";
import type { IncomingMessage } from "node:http";

/**
 * Proxies whose `X-Forwarded-For` entries are believed: IP addresses or CIDR ranges, as listed
 * in `MCP_TRUSTED_PROXIES`. Throws on an entry that is neither.
 */
export function trustedProxies(entries: readonly string[]): BlockList {
  const list = new BlockList();
  for (const entry of entries) {
    const [address = "", prefix] = entry.split("/");
    const family = isIP(address);
    if (family === 0) throw new Error(`Not an IP address or range: ${entry}`);
    const type = family === 4 ? "ipv4" : "ipv6";
    if (prefix === undefined) {
      list.addAddress(address, type);
      continue;
    }
    const bits = Number(prefix);
    if (!Number.isInteger(bits) || bits < 0 || bits > (family === 4 ? 32 : 128)) {
      throw new Error(`Invalid prefix length: ${entry}`);
    }
    list.addSubnet(address, bits, type);
  }
  return list;
}

function normalize(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  return mapped?.[1] ?? address;
}

function isTrusted(proxies: BlockList, address: string): boolean {
  const family = isIP(address);
  return family !== 0 && proxies.check(address, family === 4 ? "ipv4" : "ipv6");
}

/**
 * The client's address for the failed-authentication budget. `X-Forwarded-For` is walked from
 * the right, one hop per trusted proxy: the first address not in the trusted list is the client.
 * Entries a client wrote itself sit left of what trusted proxies appended and are never reached
 * while an untrusted hop comes first; without trusted proxies the header is ignored.
 */
export function clientAddress(req: IncomingMessage, proxies: BlockList): string {
  let address = normalize(req.socket.remoteAddress ?? "");
  const header = req.headers["x-forwarded-for"];
  const hops = (Array.isArray(header) ? header.join(",") : (header ?? ""))
    .split(",")
    .map((hop) => normalize(hop.trim()))
    .filter((hop) => hop !== "");
  while (isTrusted(proxies, address)) {
    const next = hops.pop();
    // A malformed hop cannot be a client identity: the last trusted proxy stands in for it.
    if (next === undefined || isIP(next) === 0) break;
    address = next;
  }
  return address === "" ? "unknown" : address;
}
