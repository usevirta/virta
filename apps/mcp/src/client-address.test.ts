import { describe, expect, it } from "vitest";
import { clientAddress, trustedProxies } from "./client-address";
import type { IncomingMessage } from "node:http";

const req = (remoteAddress: string, forwarded?: string) =>
  ({
    socket: { remoteAddress },
    headers: forwarded === undefined ? {} : { "x-forwarded-for": forwarded },
  }) as unknown as IncomingMessage;

describe("clientAddress", () => {
  const proxies = trustedProxies(["10.0.0.0/8", "192.168.1.5"]);

  it("ignores X-Forwarded-For without trusted proxies", () => {
    expect(clientAddress(req("203.0.113.9", "198.51.100.1"), trustedProxies([]))).toBe(
      "203.0.113.9",
    );
  });

  it("ignores X-Forwarded-For sent by an untrusted peer", () => {
    expect(clientAddress(req("203.0.113.9", "198.51.100.1"), proxies)).toBe("203.0.113.9");
  });

  it("takes the hop the trusted proxy appended, not what the client wrote", () => {
    // The client claimed 1.2.3.4; the proxy appended the real peer address.
    expect(clientAddress(req("10.0.0.2", "1.2.3.4, 203.0.113.9"), proxies)).toBe("203.0.113.9");
  });

  it("walks a chain of trusted proxies and stops at the first unknown hop", () => {
    expect(
      clientAddress(req("::ffff:10.0.0.2", "1.2.3.4, 203.0.113.9, 192.168.1.5"), proxies),
    ).toBe("203.0.113.9");
  });

  it("falls back to the proxy when the header holds no usable address", () => {
    expect(clientAddress(req("10.0.0.2", "not-an-ip"), proxies)).toBe("10.0.0.2");
    expect(clientAddress(req("10.0.0.2"), proxies)).toBe("10.0.0.2");
  });

  it("rejects entries that are not addresses or ranges", () => {
    expect(() => trustedProxies(["proxy.internal"])).toThrow();
    expect(() => trustedProxies(["10.0.0.0/33"])).toThrow();
  });
});
