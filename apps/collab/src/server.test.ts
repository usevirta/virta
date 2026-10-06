import { afterEach, describe, expect, it } from "vitest";
import { createServer } from "./server";
import type { AddressInfo } from "node:net";

describe("health endpoint", () => {
  const server = createServer();

  afterEach(() => {
    server.close();
  });

  async function baseUrl(): Promise<string> {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it("answers 200 on /health", async () => {
    const res = await fetch(`${await baseUrl()}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("answers 404 elsewhere", async () => {
    const res = await fetch(`${await baseUrl()}/nope`);
    expect(res.status).toBe(404);
  });
});
