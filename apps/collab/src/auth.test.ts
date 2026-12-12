import { agentCollabToken, generateAgentSessionSecret } from "@virta/schema/agent-sessions";
import { describe, expect, it } from "vitest";
import {
  ConnectionDenied,
  createAuthenticator,
  isAllowedOrigin,
  isServiceToken,
  type AuthRedis,
} from "./auth";
import type { Db } from "@virta/schema/db";

const serviceToken = "s".repeat(40);
const agentToken = "a".repeat(40);
const name = "doc:0b0f0f0e-4a52-4a8e-9a3b-8f1c2d3e4f50";

/** Neither store is reachable: every case below must be decided before any lookup. */
const authenticate = createAuthenticator({
  db: {} as Db,
  redis: {} as AuthRedis,
  sessionCookieSecure: true,
  sessionLifetime: { ttlSeconds: 60, absoluteTtlSeconds: 120 },
  serviceToken,
  agentToken,
});

const payload = (overrides: { documentName?: string; token?: string; cookie?: string }) => ({
  documentName: overrides.documentName ?? name,
  token: overrides.token ?? "",
  requestHeaders: new Headers(overrides.cookie ? { cookie: overrides.cookie } : {}),
  connectionConfig: { readOnly: false, isAuthenticated: false },
});

async function denial(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof ConnectionDenied)) throw new Error("expected a denial");
  return error.reason;
}

describe("isAllowedOrigin", () => {
  const web = "http://localhost:5180/app";

  it("accepts the web app origin and origin-less clients", () => {
    expect(isAllowedOrigin("http://localhost:5180", web)).toBe(true);
    expect(isAllowedOrigin(undefined, web)).toBe(true);
  });

  it("rejects any other origin", () => {
    expect(isAllowedOrigin("http://evil.example", web)).toBe(false);
    expect(isAllowedOrigin("http://localhost:5181", web)).toBe(false);
    expect(isAllowedOrigin("null", web)).toBe(false);
  });
});

describe("isServiceToken", () => {
  it("matches only the configured token", () => {
    expect(isServiceToken(serviceToken, serviceToken)).toBe(true);
    expect(isServiceToken(`${serviceToken}x`, serviceToken)).toBe(false);
    expect(isServiceToken("short", serviceToken)).toBe(false);
  });

  it("never matches when service connections are disabled", () => {
    expect(isServiceToken("", undefined)).toBe(false);
    expect(isServiceToken(serviceToken, undefined)).toBe(false);
  });
});

describe("authenticate", () => {
  it("rejects a malformed document name", async () => {
    expect(await denial(authenticate(payload({ documentName: "project:1" })))).toBe("forbidden");
  });

  it("rejects a connection without a session cookie", async () => {
    expect(await denial(authenticate(payload({})))).toBe("unauthenticated");
    expect(await denial(authenticate(payload({ cookie: "virta_session=x" })))).toBe(
      "unauthenticated",
    );
  });

  it("does not accept an offline account hint as authentication", async () => {
    expect(await denial(authenticate(payload({ token: "user:alice" })))).toBe("unauthenticated");
  });

  it("rejects a wrong service token without falling back to the cookie", async () => {
    expect(
      await denial(authenticate(payload({ token: "wrong", cookie: "__Host-virta_session=x" }))),
    ).toBe("unauthenticated");
  });

  it("never accepts the service token as the agent credential", async () => {
    const token = agentCollabToken({
      sessionId: "6f1c1d0e-6a0b-4c43-9a51-3b0b5e3f2a10",
      sessionSecret: generateAgentSessionSecret().secret,
      agentToken: serviceToken,
    });
    expect(await denial(authenticate(payload({ token })))).toBe("unauthenticated");
  });

  it("never accepts the agent credential as the service token", async () => {
    expect(await denial(authenticate(payload({ token: agentToken })))).toBe("unauthenticated");
  });
});
