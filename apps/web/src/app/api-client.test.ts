import { describe, expect, it } from "vitest";
import { z } from "zod";
import { errorResponse, fakeApi, jsonResponse } from "../test/fake-fetch";
import {
  ApiError,
  createApiClient,
  isApiError,
  parseRetryAfter,
  resolveApiBaseUrl,
} from "./api-client";

const Pong = z.object({ ok: z.boolean() });

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (isApiError(error)) return error;
    throw error;
  }
  throw new Error("expected the call to fail");
}

describe("api client", () => {
  it("sends credentials and a JSON body, and validates the response", async () => {
    const { client, calls } = fakeApi({ "POST /echo": jsonResponse({ ok: true }) });
    await expect(client.json("POST", "/echo", Pong, { a: 1 })).resolves.toEqual({ ok: true });
    expect(calls).toEqual([
      { method: "POST", url: "/echo", body: { a: 1 }, credentials: "include" },
    ]);
  });

  it("accepts responses without a body", async () => {
    const { client } = fakeApi({ "POST /auth/magic-link": new Response(null, { status: 202 }) });
    await expect(client.send("POST", "/auth/magic-link", { email: "a@b.co" })).resolves.toBe(
      undefined,
    );
  });

  it("parses the error envelope into a typed error", async () => {
    const { client } = fakeApi({
      "GET /x": jsonResponse(
        { error: { code: "locked", message: "Locked", details: { holder: "u1" } } },
        { status: 423 },
      ),
    });
    const error = await failure(client.json("GET", "/x", Pong));
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: "locked", status: 423, details: { holder: "u1" } });
  });

  it("maps unknown codes and unreadable bodies to internal", async () => {
    const { client } = fakeApi({
      "GET /a": errorResponse(400, "something_new"),
      "GET /b": new Response("<html>bad gateway</html>", { status: 502 }),
    });
    expect(await failure(client.json("GET", "/a", Pong))).toMatchObject({
      code: "internal",
      status: 400,
    });
    expect(await failure(client.json("GET", "/b", Pong))).toMatchObject({
      code: "internal",
      status: 502,
    });
  });

  it("reads Retry-After on a 429", async () => {
    const { client } = fakeApi({
      "POST /y": errorResponse(429, "rate_limited", { "retry-after": "42" }),
    });
    expect(await failure(client.send("POST", "/y"))).toMatchObject({
      code: "rate_limited",
      status: 429,
      retryAfterSeconds: 42,
    });
  });

  it("reports network failures with their own code", async () => {
    const client = createApiClient({
      baseUrl: "http://api.test",
      fetch: () => Promise.reject(new TypeError("Failed to fetch")),
    });
    expect(await failure(client.send("GET", "/x"))).toMatchObject({ code: "network", status: 0 });
  });

  it("rejects a success body that does not match the schema", async () => {
    const { client } = fakeApi({ "GET /x": jsonResponse({ ok: "yes" }) });
    expect(await failure(client.json("GET", "/x", Pong))).toMatchObject({ code: "internal" });
  });

  it("joins the base URL and path", () => {
    expect(createApiClient({ baseUrl: "/api/" }).url("/auth/me")).toBe("/api/auth/me");
    expect(createApiClient({ baseUrl: "http://localhost:3101" }).url("auth/me")).toBe(
      "http://localhost:3101/auth/me",
    );
  });
});

describe("parseRetryAfter", () => {
  it("handles seconds, dates and garbage", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(parseRetryAfter("120", now)).toBe(120);
    expect(parseRetryAfter("Thu, 01 Jan 2026 00:01:30 GMT", now)).toBe(90);
    expect(parseRetryAfter("Wed, 31 Dec 2025 00:00:00 GMT", now)).toBe(0);
    expect(parseRetryAfter("soon", now)).toBeUndefined();
    expect(parseRetryAfter(null, now)).toBeUndefined();
  });
});

describe("resolveApiBaseUrl", () => {
  it("prefers the configured value, then the dev API, then the proxy mount", () => {
    expect(resolveApiBaseUrl({ VITE_API_URL: "https://api.example", DEV: false })).toBe(
      "https://api.example",
    );
    expect(resolveApiBaseUrl({ DEV: true })).toBe("http://localhost:3101");
    expect(resolveApiBaseUrl({ VITE_API_URL: " ", DEV: false })).toBe("/api");
  });
});
