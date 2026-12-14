import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { publicOnlyLookup } from "@virta/schema/public-address";
import { afterEach, expect, it, vi } from "vitest";
import { publicFetch, RenderBudget } from "./public-fetch";
import type { LookupAddress } from "node:dns";
import type { LookupFunction } from "node:net";

const { lookup, get } = vi.hoisted(() => ({
  lookup:
    vi.fn<
      (
        host: string,
        options: { all: boolean },
        done: (error: null, addresses: LookupAddress[]) => void,
      ) => void
    >(),
  get: vi.fn<
    (
      url: URL,
      options: { lookup: LookupFunction; signal: AbortSignal },
      respond: (response: Readable) => void,
    ) => EventEmitter
  >(),
}));
vi.mock("node:dns", () => ({ lookup }));
vi.mock("node:https", () => ({ get }));

afterEach(() => {
  get.mockReset();
  lookup.mockReset();
});

const target = "https://frames.example/child";
const signal = new AbortController().signal;

it.each([
  "http://frames.example/",
  "https://frames.example:8443/",
  "https://user:pass@frames.example/",
  "https://127.0.0.1/",
  "https://[::1]/",
  "https://10.1.2.3/",
  "https://8.8.8.8/",
  "https://[2606:4700:4700::1111]/",
])("refuses %s before opening a connection", async (url) => {
  await expect(publicFetch(url, new RenderBudget(), signal)).rejects.toThrow("public HTTPS");
  expect(get).not.toHaveBeenCalled();
});

it.each([["127.0.0.1"], ["10.0.0.1"], ["8.8.8.8", "192.168.1.1"]])(
  "checks all DNS answers when connecting (%s)",
  async (...addresses) => {
    lookup.mockImplementation((_host, _options, done) =>
      done(
        null,
        addresses.map((address) => ({ address, family: 4 })),
      ),
    );
    get.mockImplementation((url, options) => {
      const request = new EventEmitter();
      queueMicrotask(() =>
        options.lookup(url.hostname, {}, (error) => {
          request.emit("error", error ?? new Error("Unexpected connection"));
        }),
      );
      return request;
    });
    await expect(publicFetch(target, new RenderBudget(), signal)).rejects.toThrow(
      "not a public address",
    );
    expect(lookup).toHaveBeenCalledWith(
      "frames.example",
      expect.objectContaining({ all: true }),
      expect.any(Function),
    );
  },
);

function respondWith(statusCode: number, headers: Record<string, string>, chunks: Buffer[]) {
  const response = Object.assign(Readable.from(chunks), { statusCode, headers });
  get.mockImplementationOnce((_url, _options, respond) => {
    respond(response);
    return new EventEmitter();
  });
  return response;
}

it("returns one redirect hop with only content and embedding headers", async () => {
  const headers = {
    "content-type": "text/html",
    location: "https://other.example/",
    "content-security-policy": "frame-ancestors 'none'",
    "x-frame-options": "DENY",
  };
  const body = Buffer.from("Moved");
  respondWith(302, { ...headers, "set-cookie": "id=123", "access-control-allow-origin": "*" }, [
    body,
  ]);
  await expect(publicFetch(target, new RenderBudget(), signal)).resolves.toEqual({
    status: 302,
    headers,
    body,
  });
  expect(get).toHaveBeenCalledOnce();
  expect(get.mock.calls[0]?.[1]).toEqual({ agent: false, lookup: publicOnlyLookup, signal });
});

it("charges streamed bytes across render resources, redirects and nested documents", async () => {
  const budget = new RenderBudget();
  expect(budget.takeBytes(64 * 1024 * 1024 - 2)).toBe(true);
  respondWith(301, { location: "/next" }, [Buffer.from("a")]);
  await publicFetch(target, budget, signal);
  const response = respondWith(200, {}, [Buffer.from("b"), Buffer.from("c")]);
  await expect(publicFetch(target, budget, signal)).rejects.toThrow("budget exceeded");
  expect(response.destroyed).toBe(true);
  expect(budget.takeBytes(1)).toBe(false);
});

it("permits at most 256 requests per capture", () => {
  const budget = new RenderBudget();
  for (let i = 0; i < 256; i++) expect(budget.takeRequest()).toBe(true);
  expect(budget.takeRequest()).toBe(false);
});
