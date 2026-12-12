import { agentCollabToken, generateAgentSessionSecret } from "@virta/schema/agent-sessions";
import { describe, expect, it } from "vitest";
import {
  ConnectionDenied,
  createAccessCheck,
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

  it("rejects an offline replica belonging to a different account than the cookie", async () => {
    const userId = "22222222-2222-4222-8222-222222222222";
    const connect = createAuthenticator({
      db: {} as Db,
      redis: {
        getex: () =>
          Promise.resolve(JSON.stringify({ userId, createdAt: new Date().toISOString() })),
      } as unknown as AuthRedis,
      sessionCookieSecure: true,
      sessionLifetime: { ttlSeconds: 60, absoluteTtlSeconds: 120 },
      serviceToken,
      agentToken,
    });
    const cookie = "__Host-virta_session=x";
    expect(await denial(connect(payload({ cookie, token: "user:alice" })))).toBe("unauthenticated");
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

it.each(["view", "comment"])(
  "keeps a %s share read-only through rechecks and denies another owner",
  async (permission) => {
    const token = "share:" + "s".repeat(43);
    const projectId = "p";
    let ownerId = projectId;
    let revoked = false;
    const query = {
      from: () => query,
      innerJoin: () => ({
        where: () =>
          revoked ? [] : [{ projectId, workspaceId: "workspace", permission, expiresAt: null }],
      }),
      where: () => [{ kind: "project", ownerId, parentDocId: null }],
    };
    const readGrant = () =>
      Promise.resolve(
        JSON.stringify({
          linkId: "11111111-1111-4111-8111-111111111111",
          userId: "22222222-2222-4222-8222-222222222222",
          loginKey: null,
        }),
      );
    const renewals: number[] = [];
    const deps = {
      db: { select: () => query } as unknown as Db,
      redis: {
        getex(_key: string, _mode: string, seconds: number) {
          renewals.push(seconds);
          return readGrant();
        },
        get: readGrant,
      } as unknown as AuthRedis,
      sessionCookieSecure: true,
      sessionLifetime: { ttlSeconds: 60, absoluteTtlSeconds: 120 },
      serviceToken,
      agentToken,
    };
    const connect = createAuthenticator(deps);
    const request = payload({ token });
    const ctx = await connect(request);
    expect(request.connectionConfig.readOnly).toBe(true);
    expect(ctx).toMatchObject({ role: "guest-" + permission, canWrite: false });
    const check = createAccessCheck(deps);
    expect(await check(ctx)).toMatchObject({ ok: true, canWrite: false });
    expect(renewals).toEqual([3600]);
    ownerId = "another";
    expect(await denial(connect(payload({ token })))).toBe("forbidden");
    revoked = true;
    expect(await check(ctx)).toEqual({ ok: false, reason: "forbidden" });
  },
);

describe("library agent access", () => {
  const actor = { kind: "agent", agentSessionId: "session", userId: "member" } as const;
  const context = { actor, sessionId: null, owner: { kind: "library", libraryId: "kit" } as const };
  function setup() {
    const token = {
      userId: "member",
      workspaceId: "workspace",
      scopes: ["library"],
      expiresAt: null,
      revokedAt: null as Date | null,
    };
    const session = {
      id: "session",
      projectId: null as string | null,
      libraryId: "kit" as string | null,
      libraryWorkspace: "workspace",
      workspaceId: "workspace",
      token,
      grant: null,
      accessToken: null,
    };
    const membership = { role: "editor", override: null, userName: "Member" };
    const library = { workspaceId: "workspace", projectId: null, workspaceRole: "editor" };
    const check = async () => {
      const rows = [session, membership, library];
      const query = {
        from: () => query,
        innerJoin: () => query,
        leftJoin: () => query,
        where: () => [rows.shift()],
      };
      return createAccessCheck({
        db: { select: () => query } as unknown as Db,
        redis: {} as AuthRedis,
        sessionCookieSecure: true,
        sessionLifetime: { ttlSeconds: 60, absoluteTtlSeconds: 120 },
        serviceToken,
        agentToken,
      })(context);
    };
    return { token, session, membership, library, check };
  }
  it.each(["editor", "admin", "viewer", "guest-edit"])(
    "checks live %s rights and revocation",
    async (role) => {
      const { membership, library, token, check } = setup();
      membership.role = library.workspaceRole = role;
      expect((await check()).ok).toBe(role === "admin" || role === "editor");
      token.revokedAt = new Date();
      expect((await check()).ok).toBe(false);
    },
  );
  it("rechecks the live library role on the next access", async () => {
    const { membership, library, check } = setup();
    expect(await check()).toMatchObject({ ok: true, canWrite: true });
    membership.role = library.workspaceRole = "viewer";
    expect((await check()).ok).toBe(false);
  });

  it("rejects other owners, project sessions, workspace mismatch and lost scope", async () => {
    const { session, token, check } = setup();
    expect(await check()).toMatchObject({ ok: true, canWrite: true });
    session.libraryId = "other";
    expect((await check()).ok).toBe(false);
    session.libraryId = null;
    session.projectId = "kit";
    expect((await check()).ok).toBe(false);
    session.libraryId = "kit";
    session.projectId = null;
    token.workspaceId = "elsewhere";
    expect((await check()).ok).toBe(false);
    token.workspaceId = "workspace";
    token.scopes = ["write", "libraryPublish"];
    expect((await check()).ok).toBe(false);
  });
});
