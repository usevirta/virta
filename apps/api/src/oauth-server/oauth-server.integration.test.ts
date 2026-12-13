import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer as createHttpServer, type RequestListener, type Server } from "node:http";
import { resolve } from "node:path";
import {
  Client,
  InsufficientScopeError,
  StreamableHTTPClientTransport,
  UnauthorizedError,
  type OAuthClientProvider,
} from "@modelcontextprotocol/client";
import {
  Global,
  Injectable,
  Module,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from "@nestjs/common";
import { APP_FILTER, APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { createBearerAuthenticate, protectedResourceMetadata } from "@virta/mcp/auth";
import { createServer as createMcpServer } from "@virta/mcp/server";
import { defineTool, ToolRegistry } from "@virta/mcp/tools";
import { registerWorkspaceTools } from "@virta/mcp/workspace";
import { MCP_SCOPES, effectiveScopes, requiresOptIn } from "@virta/schema";
import { generateApiToken, createCredentialVerifier } from "@virta/schema/api-tokens";
import {
  apiTokens,
  projectGuests,
  projects,
  auditLog,
  createDb,
  oauthClients,
  oauthGrants,
  oauthTokens,
  users,
  workspaceMembers,
  workspaces,
  type Db,
} from "@virta/schema/db";
import { findMcpCredential, generateOAuthSecret } from "@virta/schema/oauth";
import { createSession, sessionCookieName } from "@virta/schema/session";
import { and, eq, lte } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { AccessEventsService } from "../access/access-events.service";
import { AgentApiController } from "../agent-api/agent-api.controller";
import { AuditModule } from "../audit/audit.module";
import { MagicLinkService } from "../auth/magic-link.service";
import { RateLimiter } from "../auth/rate-limiter";
import { DomainExceptionFilter } from "../common/errors";
import { configureHttp } from "../common/http";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { I18nService } from "../i18n/i18n.service";
import { MailerService } from "../mail/mailer.service";
import { REDIS } from "../redis/redis.module";
import { WorkspacesModule } from "../workspaces/workspaces.module";
import { CLIENT_METADATA_RESOLVER, createClientMetadataResolver } from "./client-metadata";
import { OAuthServerModule } from "./oauth-server.module";
import type { AuthenticatedRequest } from "../auth/current-user";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { AddressInfo } from "node:net";

const root = resolve(import.meta.dirname, "../../../..");
process.loadEnvFile(resolve(root, existsSync(resolve(root, ".env")) ? ".env" : ".env.example"));
const adminUrl = process.env["DATABASE_URL"] ?? "";
const dbName = `virta_test_${randomUUID().replaceAll("-", "")}`;
const testUrl = (() => {
  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  return url.toString();
})();
const redisUrl = (() => {
  const url = new URL(process.env["REDIS_URL"] ?? "");
  url.pathname = "/13";
  return url.toString();
})();

const CLIENT_ID = "https://client.example/oauth/metadata.json";
const REDIRECT_URI = "http://127.0.0.1:43123/callback";
const WEB_URL = "http://web.test";

// Test-only stand-in for the session guard: trusts a header, never used in production code.
@Injectable()
class TestAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context
      .switchToHttp()
      .getRequest<AuthenticatedRequest & { headers: Record<string, string> }>();
    const id = request.headers["x-test-user"];
    if (id) request.userId = id;
    return true;
  }
}

/** Starts listening first, so URLs are known before the handlers that need them exist. */
async function listen(): Promise<{ server: Server; url: string }> {
  const server = createHttpServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const challengeOf = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

describe("OAuth 2.1 authorization for MCP clients", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  let db: Db;
  let app: INestApplication;
  let api: { server: Server; url: string };
  let mcp: { server: Server; url: string };
  let resource = "";
  const workspaceId = randomUUID();
  const editor = randomUUID();
  const viewer = randomUUID();
  const metadataFetches: string[] = [];

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    execFileSync("pnpm", ["db:migrate"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: testUrl },
    });
    db = createDb(testUrl);
    await redis.flushdb();
    await db.insert(users).values([
      { id: editor, email: `e-${editor}@example.com`, name: "Maya" },
      { id: viewer, email: `v-${viewer}@example.com`, name: "Noa" },
    ]);
    await db.insert(workspaces).values({ id: workspaceId, name: "W", slug: `w-${workspaceId}` });
    await db.insert(workspaceMembers).values([
      { workspaceId, userId: editor, role: "editor" },
      { workspaceId, userId: viewer, role: "viewer" },
    ]);

    api = await listen();
    mcp = await listen();
    resource = `${mcp.url}/mcp`;
    const config = {
      API_URL: api.url,
      WEB_URL,
      MCP_URL: mcp.url,
      TRUST_PROXY: false,
    } as unknown as Config;

    @Global()
    @Module({
      providers: [
        { provide: DB, useValue: db },
        { provide: REDIS, useValue: redis },
        { provide: CONFIG, useValue: config },
        { provide: MagicLinkService, useValue: {} },
        { provide: I18nService, useValue: {} },
        { provide: MailerService, useValue: {} },
        RateLimiter,
      ],
      exports: [DB, REDIS, CONFIG, RateLimiter, MagicLinkService, I18nService, MailerService],
    })
    class TestInfraModule {}

    @Module({
      imports: [TestInfraModule, OAuthServerModule, AuditModule, WorkspacesModule],
      controllers: [AgentApiController],
      providers: [
        { provide: APP_FILTER, useClass: DomainExceptionFilter },
        { provide: APP_GUARD, useClass: TestAuthGuard },
      ],
    })
    class TestAppModule {}

    const moduleRef = await Test.createTestingModule({ imports: [TestAppModule] })
      .overrideProvider(CLIENT_METADATA_RESOLVER)
      .useValue(
        createClientMetadataResolver(redis, (url) => {
          metadataFetches.push(url);
          return Promise.resolve({
            client_id: CLIENT_ID,
            client_name: "Desk Agent",
            redirect_uris: [REDIRECT_URI],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
          });
        }),
      )
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    // The production HTTP setup: CORS and the registration body limit.
    configureHttp(app as NestExpressApplication, config);
    await app.init();
    const express = app.getHttpAdapter().getInstance() as RequestListener;
    api.server.on("request", express);

    const registry = new ToolRegistry()
      .register(
        defineTool({
          name: "stub.whoami",
          title: "Who am I",
          description: "Returns the caller",
          input: z.object({}),
          permission: "read",
          handler: (_input, { actor }) =>
            Promise.resolve({
              content: [],
              structuredContent: {
                userId: actor.userId,
                workspaceId: actor.workspaceId,
                scopes: [...actor.scopes],
              },
            }),
        }),
      )
      .register(
        defineTool({
          name: "stub.write",
          title: "Write",
          description: "Needs the write scope",
          input: z.object({}),
          permission: "write",
          handler: () => Promise.resolve({ content: [] }),
        }),
      );
    registerWorkspaceTools(registry, { apiUrl: api.url });
    const verifier = createCredentialVerifier({
      // Revocation cases share one loopback address throughout this suite.
      maxFailures: 30,
      db,
      redis,
      lookup: (database, secret, now) => findMcpCredential(database, secret, resource, now),
    });
    const mcpServer = createMcpServer({
      registry,
      authenticate: createBearerAuthenticate({ resource, verifier }),
      resourceMetadata: protectedResourceMetadata({ resource, authorizationServer: api.url }),
    });
    mcp.server.on("request", (req, res) => mcpServer.emit("request", req, res));
  });

  afterAll(async () => {
    await app.close();
    api.server.close();
    mcp.server.close();
    await db.$client.end();
    redis.disconnect();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  const authorize = async (params: Record<string, string>) => {
    const url = new URL(`${api.url}/oauth/authorize`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const res = await fetch(url, { redirect: "manual" });
    expect(res.status).toBe(303);
    return new URL(res.headers.get("location") ?? "");
  };

  const validParams = (verifier: string, extra: Record<string, string> = {}) => ({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    code_challenge: challengeOf(verifier),
    code_challenge_method: "S256",
    state: "st-1",
    scope: "read write",
    resource,
    ...extra,
  });

  const approve = async (consentUrl: URL, user = editor, approved: string[] = []) => {
    const id = consentUrl.searchParams.get("request") ?? "";
    return fetch(`${api.url}/oauth/requests/${id}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": user },
      body: JSON.stringify({ workspaceId, approved }),
    });
  };

  /** Runs authorization and consent; returns the code delivered to the redirect URI. */
  const codeFor = async (verifier: string) => {
    const consentUrl = await authorize(validParams(verifier));
    expect(consentUrl.origin + consentUrl.pathname).toBe(`${WEB_URL}/oauth/consent`);
    const res = await approve(consentUrl);
    expect(res.status).toBe(200);
    const { redirectTo } = (await res.json()) as { redirectTo: string };
    const callback = new URL(redirectTo);
    expect(callback.origin + callback.pathname).toBe(REDIRECT_URI);
    expect(callback.searchParams.get("state")).toBe("st-1");
    expect(callback.searchParams.get("iss")).toBe(api.url);
    return callback.searchParams.get("code") ?? "";
  };

  const tokenRequest = (params: Record<string, string>) =>
    fetch(`${api.url}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params),
    });

  const exchange = (code: string, verifier: string | null) =>
    tokenRequest({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
      resource,
      ...(verifier === null ? {} : { code_verifier: verifier }),
    });

  type Tokens = { access_token: string; refresh_token: string; expires_in: number; scope: string };

  const tokensFor = async () => {
    const verifier = `v-${randomUUID()}-${randomUUID()}`;
    const res = await exchange(await codeFor(verifier), verifier);
    expect(res.status).toBe(200);
    return (await res.json()) as Tokens;
  };

  const callMcp = async (
    token: string,
    tool = "stub.whoami",
    args: Record<string, unknown> = {},
  ) => {
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(resource), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    try {
      return await client.callTool({ name: tool, arguments: args });
    } finally {
      await client.close();
    }
  };

  const mcpStatus = async (token: string) =>
    (
      await fetch(resource, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        // A legacy initialize: answered without a client session, after authentication.
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "probe", version: "1.0.0" },
          },
        }),
      })
    ).status;

  /** An in-memory OAuth client provider, with a metadata document URL or registering itself. */
  function makeProvider(clientMetadataUrl?: string) {
    const seen: { authorizationUrl: URL | null } = { authorizationUrl: null };
    let verifier = "";
    let tokens: Awaited<ReturnType<OAuthClientProvider["tokens"]>>;
    let information: Awaited<ReturnType<OAuthClientProvider["clientInformation"]>>;
    let discovery: Awaited<ReturnType<NonNullable<OAuthClientProvider["discoveryState"]>>>;
    const provider: OAuthClientProvider = {
      ...(clientMetadataUrl ? { clientMetadataUrl } : {}),
      get redirectUrl() {
        return REDIRECT_URI;
      },
      get clientMetadata() {
        return {
          client_name: "Desk Agent",
          redirect_uris: [REDIRECT_URI],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        };
      },
      state: () => "st-1",
      clientInformation: () => information,
      saveClientInformation: (saved) => {
        information = saved;
      },
      discoveryState: () => discovery,
      saveDiscoveryState: (saved) => {
        discovery = saved;
      },
      tokens: () => tokens,
      saveTokens: (saved) => {
        tokens = saved;
      },
      redirectToAuthorization: (url) => {
        seen.authorizationUrl = url;
      },
      saveCodeVerifier: (value) => {
        verifier = value;
      },
      codeVerifier: () => verifier,
    };
    return { provider, seen, tokens: () => tokens, information: () => information };
  }

  it("runs the full flow with an MCP client: discovery, consent, token, tool call", async () => {
    const { provider, seen, tokens } = makeProvider(CLIENT_ID);
    const transport = new StreamableHTTPClientTransport(new URL(resource), {
      authProvider: provider,
    });
    const first = new Client({ name: "desk-agent", version: "1.0.0" });
    await expect(first.connect(transport)).rejects.toBeInstanceOf(UnauthorizedError);
    expect(seen.authorizationUrl).not.toBeNull();
    const url = seen.authorizationUrl as unknown as URL;
    expect(url.origin + url.pathname).toBe(`${api.url}/oauth/authorize`);
    expect(url.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("resource")).toBe(resource);

    const consent = await fetch(url, { redirect: "manual" });
    const consentUrl = new URL(consent.headers.get("location") ?? "");
    const described = await fetch(
      `${api.url}/oauth/requests/${consentUrl.searchParams.get("request") ?? ""}`,
      { headers: { "x-test-user": editor } },
    );
    expect(await described.json()).toEqual({
      clientId: CLIENT_ID,
      clientName: "Desk Agent",
      redirectUri: REDIRECT_URI,
      verified: true,
      localRedirect: true,
      // A client naming no scope asks for every one.
      scopes: [...MCP_SCOPES],
    });
    const approved = await approve(consentUrl);
    const callback = new URL(((await approved.json()) as { redirectTo: string }).redirectTo);
    await transport.finishAuth(
      callback.searchParams.get("code") ?? "",
      callback.searchParams.get("iss") ?? undefined,
    );
    expect(tokens()?.access_token).toMatch(/^vat_/);

    const client = new Client({ name: "desk-agent", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(resource), { authProvider: provider }),
    );
    const result = await client.callTool({ name: "stub.whoami", arguments: {} });
    expect(result.structuredContent).toEqual({
      userId: editor,
      workspaceId,
      // Consent grants the core scopes the role allows; opt-in scopes stay unchecked.
      scopes: effectiveScopes(MCP_SCOPES, "editor").filter((scope) => !requiresOptIn(scope)),
    });
    await client.close();
    expect(metadataFetches).toEqual([CLIENT_ID]);
  });

  it("registers a client dynamically and runs the full flow with it", async () => {
    const register = (body: unknown) =>
      fetch(`${api.url}/oauth/register`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://x.test" },
        body: JSON.stringify(body),
      });
    const refused = [
      [{ redirect_uris: ["http://client.example/cb"] }, "invalid_redirect_uri"],
      [
        { redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: "client_secret_basic" },
        "invalid_client_metadata",
      ],
      [{ redirect_uris: [REDIRECT_URI], client_name: "x".repeat(9000) }, "invalid_client_metadata"],
      [{ redirect_uris: [] }, "invalid_client_metadata"],
      ["not an object", "invalid_client_metadata"],
    ] as const;
    for (const [body, error] of refused) {
      const res = await register(body);
      expect(res.status, error).toBe(400);
      expect(await res.json()).toMatchObject({ error });
    }

    const { provider, seen, tokens, information } = makeProvider();
    const transport = new StreamableHTTPClientTransport(new URL(resource), {
      authProvider: provider,
    });
    await expect(
      new Client({ name: "dcr-client", version: "1.0.0" }).connect(transport),
    ).rejects.toBeInstanceOf(UnauthorizedError);
    const clientId = information()?.client_id ?? "";
    expect(clientId).toMatch(/^vcl_/);
    const url = seen.authorizationUrl as unknown as URL;
    expect(url.searchParams.get("client_id")).toBe(clientId);
    const consentUrl = new URL(
      (await fetch(url, { redirect: "manual" })).headers.get("location") ?? "",
    );
    // The consent screen gets the opaque id, marked as an unverified registration.
    const described = await fetch(
      `${api.url}/oauth/requests/${consentUrl.searchParams.get("request") ?? ""}`,
      { headers: { "x-test-user": editor } },
    );
    expect(await described.json()).toMatchObject({
      clientId,
      verified: false,
      redirectUri: REDIRECT_URI,
    });
    const approved = await approve(consentUrl);
    const callback = new URL(((await approved.json()) as { redirectTo: string }).redirectTo);
    await transport.finishAuth(
      callback.searchParams.get("code") ?? "",
      callback.searchParams.get("iss") ?? undefined,
    );
    expect(tokens()?.access_token).toMatch(/^vat_/);
    const client = new Client({ name: "dcr-client", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(resource), { authProvider: provider }),
    );
    expect((await client.callTool({ name: "stub.whoami", arguments: {} })).isError).toBeFalsy();
    await client.close();

    // Pre-consent errors of a registered client stay on Virta's page, never at its callback.
    const verifier = `v-${randomUUID()}-${randomUUID()}`;
    const preConsentErrors: Record<string, string>[] = [
      { client_id: clientId, code_challenge_method: "plain" },
      { client_id: clientId, resource: "https://evil.example/mcp" },
      { client_id: clientId, response_type: "token" },
    ];
    for (const extra of preConsentErrors) {
      const location = await authorize(validParams(verifier, extra));
      expect(location.origin + location.pathname).toBe(`${WEB_URL}/oauth/consent`);
      expect(location.searchParams.get("error")).not.toBeNull();
    }

    // A successful refresh keeps the registration alive.
    const soon = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await db
      .update(oauthClients)
      .set({ expiresAt: soon })
      .where(eq(oauthClients.clientId, clientId));
    const refreshed = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: tokens()?.refresh_token ?? "",
      client_id: clientId,
    });
    expect(refreshed.status).toBe(200);
    const [kept] = await db
      .select({ expiresAt: oauthClients.expiresAt })
      .from(oauthClients)
      .where(eq(oauthClients.clientId, clientId));
    expect(kept?.expiresAt.getTime()).toBeGreaterThan(Date.now() + 80 * 24 * 60 * 60 * 1000);

    // An expired registration no longer resolves.
    await db
      .update(oauthClients)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(oauthClients.clientId, clientId));
    const expired = await authorize(validParams(verifier, { client_id: clientId }));
    expect(expired.origin + expired.pathname).toBe(`${WEB_URL}/oauth/consent`);
    expect(expired.searchParams.get("error")).toBe("invalid_client");
  });

  it("implies read: a credential issued without it can still open the project", async () => {
    const verifier = `v-${randomUUID()}-${randomUUID()}`;
    const consentUrl = await authorize(validParams(verifier, { scope: "write" }));
    const described = await fetch(
      `${api.url}/oauth/requests/${consentUrl.searchParams.get("request") ?? ""}`,
      { headers: { "x-test-user": editor } },
    );
    expect(await described.json()).toMatchObject({ scopes: ["read", "write"] });
    const { redirectTo } = (await (await approve(consentUrl)).json()) as { redirectTo: string };
    const code = new URL(redirectTo).searchParams.get("code") ?? "";
    const tokens = (await (await exchange(code, verifier)).json()) as Tokens;
    expect(tokens.scope).toBe("read write");
    expect((await callMcp(tokens.access_token)).structuredContent).toMatchObject({
      scopes: ["read", "write"],
    });
  });

  it("deletes expired registrations in bounded batches as new clients register", async () => {
    const past = new Date(Date.now() - 1000);
    await db.insert(oauthClients).values(
      [1, 2, 3].map((n) => ({
        clientId: `vcl_expired-${String(n)}-${randomUUID()}`,
        clientName: "Old",
        redirectUris: [REDIRECT_URI],
        createdAt: past,
        expiresAt: past,
      })),
    );
    const res = await fetch(`${api.url}/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: [REDIRECT_URI], client_name: "New" }),
    });
    expect(res.status).toBe(201);
    const left = await db
      .select({ id: oauthClients.id })
      .from(oauthClients)
      .where(lte(oauthClients.expiresAt, new Date()));
    expect(left).toEqual([]);
  });

  it("bounds the registration body while reading it, without Content-Length", async () => {
    const encoder = new TextEncoder();
    const chunk = encoder.encode(" ".repeat(1024));
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent === 0) controller.enqueue(encoder.encode(`{"redirect_uris":["${REDIRECT_URI}"]`));
        if (sent >= 16) {
          controller.enqueue(encoder.encode("}"));
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(chunk);
      },
    });
    const res = await fetch(`${api.url}/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      duplex: "half",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_client_metadata" });
  });

  it("answers browser clients' preflights on the client endpoints for any origin", async () => {
    for (const path of ["/oauth/register", "/oauth/token", "/oauth/revoke"]) {
      const preflight = await fetch(`${api.url}${path}`, {
        method: "OPTIONS",
        headers: {
          origin: "https://client.example",
          "access-control-request-method": "POST",
          "access-control-request-headers": "content-type",
        },
      });
      expect(preflight.status, path).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
      expect(preflight.headers.get("access-control-allow-methods")).toContain("POST");
      expect(preflight.headers.get("access-control-allow-headers")).toContain("content-type");
      expect(preflight.headers.get("access-control-allow-credentials")).toBeNull();
    }
    const registered = await fetch(`${api.url}/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://client.example" },
      body: JSON.stringify({ redirect_uris: [REDIRECT_URI] }),
    });
    expect(registered.status).toBe(201);
    expect(registered.headers.get("access-control-allow-origin")).toBe("*");
    // The web app's own endpoints keep their credentialed, single-origin policy.
    const consent = await fetch(`${api.url}/oauth/requests/${"r".repeat(43)}`, {
      method: "OPTIONS",
      headers: { origin: "https://client.example", "access-control-request-method": "GET" },
    });
    expect(consent.headers.get("access-control-allow-origin")).toBe(WEB_URL);
  });

  it("revokes nothing when a replay fails the code's bindings", async () => {
    const verifier = `v-${randomUUID()}-${randomUUID()}`;
    const code = await codeFor(verifier);
    const tokens = (await (await exchange(code, verifier)).json()) as Tokens;
    for (const replay of [
      exchange(code, `${verifier}x`),
      exchange(code, null),
      tokenRequest({
        grant_type: "authorization_code",
        code,
        redirect_uri: "http://127.0.0.1:43124/callback",
        client_id: CLIENT_ID,
        code_verifier: verifier,
      }),
    ]) {
      expect(await (await replay).json()).toMatchObject({ error: "invalid_grant" });
    }
    expect(await mcpStatus(tokens.access_token)).toBe(200);
  });

  it("lets only one of two concurrent exchanges win, and the replay revokes its tokens", async () => {
    const verifier = `v-${randomUUID()}-${randomUUID()}`;
    const code = await codeFor(verifier);
    const answers = await Promise.all([exchange(code, verifier), exchange(code, verifier)]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 400]);
    const winner = answers.find((answer) => answer.status === 200);
    const tokens = (await winner?.json()) as Tokens;
    expect(await mcpStatus(tokens.access_token)).toBe(401);
  });

  it("revokes the tokens of the first exchange when a code is replayed", async () => {
    const verifier = `v-${randomUUID()}-${randomUUID()}`;
    const code = await codeFor(verifier);
    const first = await exchange(code, verifier);
    expect(first.status).toBe(200);
    const tokens = (await first.json()) as Tokens;
    expect(await mcpStatus(tokens.access_token)).toBe(200);
    const event = vi.spyOn(app.get(AccessEventsService), "changed").mockClear();
    const replay = await exchange(code, verifier);
    expect(await replay.json()).toMatchObject({ error: "invalid_grant" });
    expect(event).toHaveBeenCalledExactlyOnceWith({ workspaceId, userId: editor });
    event.mockRestore();
    expect(await mcpStatus(tokens.access_token)).toBe(401);
    const refreshed = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: CLIENT_ID,
    });
    expect(refreshed.status).toBe(400);
  });

  it("narrows a refreshed access token, and a write call then gets a scope challenge", async () => {
    const tokens = await tokensFor();
    const res = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: CLIENT_ID,
      scope: "read",
    });
    const narrowed = (await res.json()) as Tokens;
    expect(narrowed.scope).toBe("read");
    expect((await callMcp(narrowed.access_token)).structuredContent).toMatchObject({
      scopes: ["read"],
    });
    const challenge = await callMcp(narrowed.access_token, "stub.write").catch(
      (error: unknown) => error,
    );
    expect(challenge).toBeInstanceOf(InsufficientScopeError);
    expect((challenge as InsufficientScopeError).requiredScope).toBe("read write");
    expect((challenge as InsufficientScopeError).resourceMetadataUrl?.toString()).toBe(
      `${mcp.url}/.well-known/oauth-protected-resource/mcp`,
    );

    // The refresh token keeps the authorization's scopes (RFC 6749 §6).
    const widened = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: narrowed.refresh_token,
      client_id: CLIENT_ID,
    });
    const restored = (await widened.json()) as Tokens;
    expect(restored.scope).toBe("read write");
    expect((await callMcp(restored.access_token, "stub.write")).isError).toBeFalsy();
  });

  it("publishes authorization server metadata with S256 only and metadata-document clients", async () => {
    const res = await fetch(`${api.url}/.well-known/oauth-authorization-server`);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const metadata = (await res.json()) as Record<string, unknown>;
    expect(metadata).toMatchObject({
      issuer: api.url,
      authorization_endpoint: `${api.url}/oauth/authorize`,
      token_endpoint: `${api.url}/oauth/token`,
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
      registration_endpoint: `${api.url}/oauth/register`,
    });
  });

  it("fails the exchange with a missing or wrong PKCE verifier, and the code is then spent", async () => {
    const verifier = `v-${randomUUID()}-${randomUUID()}`;
    const missing = await codeFor(verifier);
    const noVerifier = await exchange(missing, null);
    expect(noVerifier.status).toBe(400);
    expect(await noVerifier.json()).toMatchObject({ error: "invalid_grant" });
    expect((await exchange(missing, verifier)).status).toBe(400);

    const wrong = await codeFor(verifier);
    const res = await exchange(wrong, `${verifier}x`);
    expect(await res.json()).toMatchObject({ error: "invalid_grant" });
    expect((await exchange(wrong, verifier)).status).toBe(400);

    const good = await codeFor(verifier);
    expect((await exchange(good, verifier)).status).toBe(200);
    expect((await exchange(good, verifier)).status).toBe(400);
  });

  it("rejects plain or missing PKCE back at the client's redirect URI", async () => {
    const verifier = `v-${randomUUID()}-${randomUUID()}`;
    const variants: Record<string, string>[] = [
      { code_challenge_method: "plain", code_challenge: verifier },
      { code_challenge_method: "" },
    ];
    for (const extra of variants) {
      const location = await authorize(validParams(verifier, extra));
      expect(location.origin + location.pathname).toBe(REDIRECT_URI);
      expect(location.searchParams.get("error")).toBe("invalid_request");
      expect(location.searchParams.get("state")).toBe("st-1");
      expect(location.searchParams.get("iss")).toBe(api.url);
    }
    const params: Record<string, string> = validParams(verifier);
    delete params["code_challenge"];
    const location = await authorize(params);
    expect(location.searchParams.get("error")).toBe("invalid_request");
  });

  it("never redirects to an unregistered URI and refuses another resource", async () => {
    const verifier = `v-${randomUUID()}-${randomUUID()}`;
    for (const redirect of [`${REDIRECT_URI}/x`, "http://127.0.0.1:43124/callback"]) {
      const location = await authorize(validParams(verifier, { redirect_uri: redirect }));
      expect(location.origin + location.pathname).toBe(`${WEB_URL}/oauth/consent`);
      expect(location.searchParams.get("error")).toBe("invalid_redirect_uri");
    }
    const other = await authorize(validParams(verifier, { resource: "https://evil.example/mcp" }));
    expect(other.origin + other.pathname).toBe(REDIRECT_URI);
    expect(other.searchParams.get("error")).toBe("invalid_target");
  });

  it("answers an unauthenticated MCP request with 401 and the metadata pointer", async () => {
    const res = await fetch(resource, { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(
      `resource_metadata="${mcp.url}/.well-known/oauth-protected-resource/mcp"`,
    );
    const metadata = await fetch(`${mcp.url}/.well-known/oauth-protected-resource/mcp`);
    expect(await metadata.json()).toMatchObject({ resource, authorization_servers: [api.url] });
  });

  it("never accepts a token issued for another audience", async () => {
    const [grant] = await db
      .insert(oauthGrants)
      .values({
        userId: editor,
        workspaceId,
        clientId: CLIENT_ID,
        clientName: "Elsewhere",
        scopes: ["read"],
        resource: "https://other.example/mcp",
      })
      .returning({ id: oauthGrants.id });
    const access = generateOAuthSecret("access");
    await db.insert(oauthTokens).values({
      grantId: grant?.id ?? "",
      kind: "access",
      hash: access.hash,
      expiresAt: new Date(Date.now() + 60_000),
    });
    expect(await mcpStatus(access.secret)).toBe(401);
  });

  it("publishes the replaced grant on re-approval", async () => {
    const first = await tokensFor();
    const event = vi.spyOn(app.get(AccessEventsService), "changed").mockClear();
    await tokensFor();
    expect(event).toHaveBeenCalledExactlyOnceWith({ workspaceId, userId: editor });
    event.mockRestore();
    expect(await mcpStatus(first.access_token)).toBe(401);
  });

  it("rotates refresh tokens and revokes the grant when one is replayed", async () => {
    const tokens = await tokensFor();
    expect(tokens.expires_in).toBe(3600);
    const refresh = (token: string) =>
      tokenRequest({ grant_type: "refresh_token", refresh_token: token, client_id: CLIENT_ID });
    const rotatedRes = await refresh(tokens.refresh_token);
    expect(rotatedRes.status).toBe(200);
    const rotated = (await rotatedRes.json()) as Tokens;
    expect(rotated.refresh_token).not.toBe(tokens.refresh_token);
    expect(await mcpStatus(rotated.access_token)).toBe(200);

    const event = vi.spyOn(app.get(AccessEventsService), "changed").mockClear();
    const replay = await refresh(tokens.refresh_token);
    expect(await replay.json()).toMatchObject({ error: "invalid_grant" });
    expect(event).toHaveBeenCalledExactlyOnceWith({ workspaceId, userId: editor });
    event.mockRestore();
    expect(await mcpStatus(rotated.access_token)).toBe(401);
    expect((await refresh(rotated.refresh_token)).status).toBe(400);
  });

  it("revokes at once: disconnecting a client, or the client revoking its token", async () => {
    const tokens = await tokensFor();
    expect(await mcpStatus(tokens.access_token)).toBe(200);
    const list = await fetch(`${api.url}/workspaces/${workspaceId}/oauth-grants`, {
      headers: { "x-test-user": editor },
    });
    const grants = (
      (await list.json()) as {
        id: string;
        clientId: string;
        clientName: string;
        scopes: string[];
      }[]
    ).filter((grant) => grant.clientId === CLIENT_ID);
    // Re-authorizing the same client replaced the earlier grants: one entry.
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ clientName: "Desk Agent", scopes: ["read", "write"] });
    const event = vi.spyOn(app.get(AccessEventsService), "changed").mockClear();
    const removed = await fetch(
      `${api.url}/workspaces/${workspaceId}/oauth-grants/${grants[0]?.id ?? ""}`,
      { method: "DELETE", headers: { "x-test-user": editor } },
    );
    expect(removed.status).toBe(204);
    expect(event).toHaveBeenCalledExactlyOnceWith({ workspaceId, userId: editor });
    event.mockRestore();
    expect(await mcpStatus(tokens.access_token)).toBe(401);
    const [entry] = await db
      .select()
      .from(auditLog)
      .where(
        and(eq(auditLog.action, "agent.token_revoke"), eq(auditLog.target, grants[0]?.id ?? "")),
      );
    expect(entry).toMatchObject({ actorId: editor, actorKind: "user" });

    const second = await tokensFor();
    const revocation = vi.spyOn(app.get(AccessEventsService), "changed").mockClear();
    const revoked = await fetch(`${api.url}/oauth/revoke`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://x.test" },
      body: new URLSearchParams({ token: second.refresh_token, client_id: CLIENT_ID }),
    });
    expect(revoked.status).toBe(200);
    expect(revocation).toHaveBeenCalledExactlyOnceWith({ workspaceId, userId: editor });
    revocation.mockRestore();
    expect(await mcpStatus(second.access_token)).toBe(401);
  });

  it("only grants requested opt-in scopes that the user approved and may hold", async () => {
    const verifier = `v-${randomUUID()}-${randomUUID()}`;
    const consent = await authorize(validParams(verifier, { scope: "projects members git" }));
    const response = await approve(consent, editor, ["projects", "members", "export"]);
    const { redirectTo } = (await response.json()) as { redirectTo: string };
    const token = await exchange(new URL(redirectTo).searchParams.get("code") ?? "", verifier);
    expect(await token.json()).toMatchObject({ scope: "read projects" });
  });

  const issueMembersToken = async (userId: string, workspaceId: string) => {
    const { secret, hash, prefix } = generateApiToken();
    await db
      .insert(apiTokens)
      .values({ userId, workspaceId, name: "Desk", hash, prefix, scopes: ["members"] });
    return secret;
  };

  it("rejects a browser session without a bearer on every agent API route", async () => {
    const sessionId = await createSession(redis, editor, {
      ttlSeconds: 300,
      absoluteTtlSeconds: 600,
    });
    for (const path of ["session.whoami", "workspace.get", "member.list", "audit.list"]) {
      const response = await fetch(`${api.url}/agent-api/${path}`, {
        method: "POST",
        headers: {
          cookie: `${sessionCookieName(false)}=${sessionId}`,
          "x-test-user": editor,
          "content-type": "application/json",
        },
        body: "{}",
      });
      expect(response.status, path).toBe(401);
      expect(await response.json()).toMatchObject({ error: { code: "unauthenticated" } });
    }
  });

  it("isolates member and audit pages by credential workspace for the same admin", async () => {
    const owner = randomUUID();
    await db.insert(users).values({ id: owner, email: `${owner}@example.com`, name: "Owner" });
    const seed = async (member: string) => {
      const id = randomUUID();
      await db.insert(workspaces).values({ id, name: "Workspace", slug: `w-${id}` });
      await db.insert(workspaceMembers).values([
        { workspaceId: id, userId: owner, role: "admin" },
        { workspaceId: id, userId: member, role: "viewer" },
      ]);
      await db.insert(auditLog).values([
        { workspaceId: id, actorId: owner, actorKind: "user", action: "workspace.create" },
        { workspaceId: id, actorId: owner, actorKind: "user", action: "workspace.update" },
      ]);
      return { id, token: await issueMembersToken(owner, id), members: [owner, member].sort() };
    };
    const left = await seed(editor);
    const right = await seed(viewer);
    for (const [current, other] of [
      [left, right],
      [right, left],
    ] as const) {
      for (const tool of ["member.list", "audit.list"] as const) {
        const first = await callMcp(current.token, tool, { limit: 1 });
        const cursor = z
          .object({ nextCursor: z.string().min(1) })
          .parse(first.structuredContent).nextCursor;
        const args = { limit: 1, cursor };
        const second = await callMcp(current.token, tool, args);
        expect(second.structuredContent).toMatchObject({ nextCursor: null });
        if (tool === "member.list") {
          expect(first.structuredContent).toMatchObject({
            members: [{ userId: current.members[0] }],
          });
          expect(second.structuredContent).toMatchObject({
            members: [{ userId: current.members[1] }],
          });
        } else {
          expect(first.structuredContent).toMatchObject({
            entries: [{ workspaceId: current.id, action: "workspace.update" }],
          });
          expect(second.structuredContent).toMatchObject({
            entries: [{ workspaceId: current.id, action: "workspace.create" }],
          });
        }
        expect(await callMcp(other.token, tool, args)).toMatchObject({
          isError: true,
          structuredContent: { code: "validation" },
        });
      }
    }
  });

  it("checks workspace reads, pagination and grant changes at both boundaries", async () => {
    const metadata = await fetch(`${mcp.url}/.well-known/oauth-protected-resource/mcp`);
    expect(await metadata.json()).toMatchObject({ scopes_supported: MCP_SCOPES });
    const { access_token } = await tokensFor();
    expect((await callMcp(access_token, "session.whoami")).structuredContent).toEqual({
      userId: editor,
      workspaceId,
      role: "editor",
      scopes: ["read", "write"],
      credentialKind: "oauth",
      clientName: "Desk Agent",
    });
    const direct = (token: string, path: string, body: unknown = {}) =>
      fetch(`${api.url}/agent-api/${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "x-test-user": viewer,
        },
        body: JSON.stringify(body),
      });
    expect((await direct(access_token, "audit.list")).status).toBe(403);
    expect(
      (await direct(access_token, "workspace.get", { workspaceId: randomUUID() })).status,
    ).toBe(400);
    expect((await direct(access_token, "member.list", { userId: viewer })).status).toBe(400);
    const owner = randomUUID();
    await db.insert(users).values({ id: owner, email: `${owner}@example.com`, name: "Owner" });
    await db.insert(workspaceMembers).values({ workspaceId, userId: owner, role: "admin" });
    const secret = await issueMembersToken(owner, workspaceId);
    expect((await callMcp(secret, "session.whoami")).structuredContent).toEqual({
      userId: owner,
      workspaceId,
      role: "admin",
      scopes: ["read", "members"],
      credentialKind: "api_token",
      clientName: "Desk",
    });
    expect((await callMcp(secret, "workspace.get")).structuredContent).toMatchObject({
      id: workspaceId,
      role: "admin",
      importOrigins: [],
      limits: { importOrigins: 50 },
    });
    const first = (await callMcp(secret, "member.list", { limit: 2 })).structuredContent as {
      nextCursor: string;
      members: unknown[];
    };
    expect(first.members).toHaveLength(2);
    expect(
      (await callMcp(secret, "member.list", { cursor: first.nextCursor })).structuredContent,
    ).toMatchObject({ members: [{ userId: expect.any(String) as string }], nextCursor: null });
    await db.insert(auditLog).values(
      [owner, owner, editor].map((actorId) => ({
        workspaceId,
        actorId,
        actorKind: "user" as const,
        action: "workspace.update",
      })),
    );
    await db
      .insert(auditLog)
      .values({ workspaceId, actorId: owner, actorKind: "user", action: "workspace.create" });
    const filter = { action: "workspace.update", actorId: owner, limit: 1 };
    const audit = (await callMcp(secret, "audit.list", filter)).structuredContent as {
      nextCursor: string;
    };
    expect(audit).toMatchObject({ entries: [{ actorId: owner, action: filter.action }] });
    expect(
      (await callMcp(secret, "audit.list", { ...filter, cursor: audit.nextCursor }))
        .structuredContent,
    ).toMatchObject({ entries: [{ actorId: owner, action: filter.action }], nextCursor: null });
    await db
      .update(workspaceMembers)
      .set({ role: "viewer" })
      .where(eq(workspaceMembers.userId, owner));
    expect((await direct(secret, "audit.list")).status).toBe(403);
    expect((await callMcp(secret, "session.whoami")).structuredContent).toMatchObject({
      scopes: ["read"],
    });
    await db.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.userId, owner));
    expect((await direct(secret, "workspace.get")).status).toBe(401);
    expect(await mcpStatus(secret)).toBe(401);
    const guest = randomUUID(),
      projectId = randomUUID();
    await db.insert(users).values({ id: guest, email: `${guest}@example.com`, name: "Guest" });
    await db
      .insert(projects)
      .values({ id: projectId, workspaceId, createdBy: editor, name: "Demo", slug: "demo" });
    await db
      .insert(projectGuests)
      .values({ projectId, userId: guest, invitedBy: editor, permission: "edit" });
    const guestToken = await issueMembersToken(guest, workspaceId);
    expect((await direct(guestToken, "member.list")).status).toBe(401);
    expect(await mcpStatus(guestToken)).toBe(401);
  });

  it("caps scopes by role: viewers cannot authorize, a downgrade narrows live tokens", async () => {
    const verifier = `v-${randomUUID()}-${randomUUID()}`;
    const consentUrl = await authorize(validParams(verifier));
    expect((await approve(consentUrl, viewer)).status).toBe(403);

    const tokens = await tokensFor();
    expect((await callMcp(tokens.access_token, "stub.write")).isError).toBeFalsy();
    await db
      .update(workspaceMembers)
      .set({ role: "viewer" })
      .where(
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, editor)),
      );
    await expect(callMcp(tokens.access_token, "stub.write")).rejects.toBeInstanceOf(
      InsufficientScopeError,
    );
    expect((await callMcp(tokens.access_token)).structuredContent).toMatchObject({
      scopes: ["read"],
    });

    await db
      .delete(workspaceMembers)
      .where(
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, editor)),
      );
    expect(await mcpStatus(tokens.access_token)).toBe(401);
    await db.insert(workspaceMembers).values({ workspaceId, userId: editor, role: "editor" });
    // The removal revoked the grant: a re-invitation does not bring it back.
    expect(await mcpStatus(tokens.access_token)).toBe(401);
  });
});
