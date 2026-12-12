import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { isPublicAddress as publicAddress } from "@virta/schema/public-address";
import { afterEach, describe, it, expect, vi } from "vitest";
import { downloadAsset, MAX_UPLOAD_BYTES } from "./asset-download";
import type { LookupAddress } from "node:dns";
import type { LookupFunction } from "node:net";

describe("asset origins", () => {
  it.each([
    "127.0.0.1",
    "169.254.169.254",
    "10.3.4.5",
    "172.31.0.1",
    "192.168.9.9",
    "100.64.1.1",
    "224.0.0.2",
    "::1",
    "::8.8.8.8",
    "::ffff:ffff",
    "fec0::1",
    "feff:ffff::1",
    "::ffff:127.0.0.1",
  ])("rejects %s", (address) => {
    expect(publicAddress(address)).toBe(false);
  });
  it("accepts globally routable IPv4", () => {
    expect(publicAddress("8.8.8.8")).toBe(true);
  });
  it.each([
    "http://example.org/a",
    "https://127.0.0.1/a",
    "https://[::1]/a",
    "https://user@assets.example/a",
    "https://assets.example:9000/a",
  ])("refuses %s before connecting", async (url) => {
    await expect(
      downloadAsset(url, "image/png", new AbortController().signal),
    ).rejects.toMatchObject({ code: "validation" });
  });
});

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

describe("asset downloads", () => {
  const download = () =>
    downloadAsset("https://assets.example/file", "image/png", new AbortController().signal);

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    get.mockReset();
    lookup.mockReset();
  });

  it.each([["10.0.0.2"], ["8.8.8.8", "10.0.0.2"]])(
    "rejects a private DNS answer including in a mixed set (%s)",
    async (...addresses) => {
      lookup.mockImplementation((_host, _options, done) =>
        done(
          null,
          addresses.map((address) => ({ address, family: 4 })),
        ),
      );
      get.mockImplementation((url, options, respond) => {
        const request = new EventEmitter();
        queueMicrotask(() =>
          options.lookup(url.hostname, {}, (error) => {
            if (error) request.emit("error", error);
            else respond(response(200, "image/png", []));
          }),
        );
        return request;
      });
      await expect(download()).rejects.toMatchObject({
        code: "validation",
        message: "Could not retrieve asset",
      });
      expect(lookup).toHaveBeenCalledWith(
        "assets.example",
        expect.objectContaining({ all: true }),
        expect.any(Function),
      );
    },
  );

  function response(statusCode: number, mime: string, chunks: Buffer[]) {
    return Object.assign(Readable.from(chunks), {
      statusCode,
      headers: { "content-type": mime, location: "https://other.example/file" },
    });
  }

  it.each([
    [302, "image/png"],
    [200, "image/jpeg"],
  ] as const)("refuses HTTP %i with %s", async (status, mime) => {
    const body = response(status, mime, []);
    get.mockImplementation((_url, _options, respond) => {
      respond(body);
      return new EventEmitter();
    });
    await expect(download()).rejects.toMatchObject({ code: "validation" });
    expect(body.destroyed).toBe(true);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it.each([0, 1])("checks the streamed byte total at 4 MiB plus %i", async (extra) => {
    const body = response(200, "image/png; charset=binary", [
      Buffer.alloc(MAX_UPLOAD_BYTES - 1),
      Buffer.alloc(1 + extra),
    ]);
    get.mockImplementation((_url, _options, respond) => {
      respond(body);
      return new EventEmitter();
    });
    if (extra) {
      await expect(download()).rejects.toMatchObject({
        code: "validation",
        message: "Asset too large",
      });
    } else {
      await expect(download()).resolves.toHaveLength(MAX_UPLOAD_BYTES);
    }
  });

  it("aborts a stalled request after 15 seconds", async () => {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), ms);
      return controller.signal;
    });
    get.mockImplementation((_url, { signal }) => {
      const request = new EventEmitter();
      signal.addEventListener("abort", () => request.emit("error", new Error("aborted")));
      return request;
    });
    const result = download();
    vi.advanceTimersByTime(14999);
    expect(get.mock.calls[0]?.[1].signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    await expect(result).rejects.toMatchObject({
      code: "validation",
      message: "Could not retrieve asset",
    });
  });
});
