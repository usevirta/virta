import "reflect-metadata";
import { RequestMethod, type CanActivate, type INestApplication } from "@nestjs/common";
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import {
  ApplicationConfig,
  DiscoveryModule,
  DiscoveryService,
  MetadataScanner,
  Reflector,
} from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentGuard, AgentScope, AgentSessionGuard } from "../agent-api/agent.guard";
import { AppModule } from "../app.module";
import { configureHttp } from "../common/http";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { REDIS } from "../redis/redis.module";
import { AuthGuard } from "./auth.guard";
import { ProviderParam } from "./oauth/oauth.controller";
import { IS_PUBLIC } from "./public.decorator";
import type { NestExpressApplication } from "@nestjs/platform-express";

type Route = {
  method: string;
  path: string;
  isPublic: boolean;
  guarded: boolean;
  agentGuarded: boolean;
  sessionGuarded: boolean;
  agentScope: string | string[] | undefined;
};

const SESSION_ROUTES = {
  "POST /agent-actions/:sessionId/snapshot.replay": "write",
  "POST /agent-actions/:sessionId/export.run": "export",
  "POST /agent-actions/:sessionId/export.status": "export",
  "POST /agent-actions/:sessionId/git.push": ["git", "export"],
  "POST /agent-actions/:sessionId/git.status": ["git", "export"],
};

const AGENT_ROUTES = {
  "POST /agent-api/git.get": "git",
  "POST /agent-api/git.connect": "git",
  "POST /agent-api/git.disconnect": "git",
  "POST /agent-api/component.instances": "read",
  "POST /agent-api/component.count": "write",
  "POST /agent-api/asset.usages": "read",
  "POST /agent-api/asset.delete": "write",
  "POST /agent-api/asset.alias": "write",
  "POST /agent-api/import.git": "git",

  "POST /agent-api/project.create": "projects",
  "POST /agent-api/project.update": "projects",
  "POST /agent-api/project.archive": "projects",
  "POST /agent-api/guest.list": "guests",
  "POST /agent-api/guest.invite": "guests",
  "POST /agent-api/guest.update": "guests",
  "POST /agent-api/guest.remove": "guests",
  "POST /agent-api/override.list": "overrides",
  "POST /agent-api/override.set": "overrides",
  "POST /agent-api/override.remove": "overrides",
  "POST /agent-api/workspace.rename": "members",
  "POST /agent-api/member.add": "members",
  "POST /agent-api/member.setRole": "members",
  "POST /agent-api/member.remove": "members",
  "POST /agent-api/member.resend": "members",
  "POST /agent-api/version.get": "read",
  "POST /agent-api/version.update": "write",
  "POST /agent-api/version.delete": "write",
  "POST /agent-api/version.restore": "write",
  "POST /agent-api/version.restoreStatus": "write",
  "POST /agent-api/lock.list": "read",
  "POST /agent-api/lock.request": "lock",
  "POST /agent-api/lock.forceRelease": "members",

  "POST /agent-api/session.whoami": "read",
  "POST /agent-api/workspace.get": "read",
  "POST /agent-api/member.list": "read",
  "POST /agent-api/audit.list": "members",
  "POST /agent-api/library.create": "library",
  "POST /agent-api/library.update": "library",
  "POST /agent-api/library.delete": "library",
  "POST /agent-api/library.addComponent": "library",
  "POST /agent-api/library.publish": "libraryPublish",
  "POST /agent-api/library.list": "read",
  "POST /agent-api/library.get": "read",
  "POST /agent-api/library.updates": "read",
  "POST /agent-api/library.link": "write",
  "POST /agent-api/library.pin": "write",
  "POST /agent-api/library.unlink": "write",
  "POST /agent-api/library.acceptUpdate": "write",
  "POST /agent-api/library.copy": "write",
  "POST /agent-api/notification.list": "read",
  "POST /agent-api/notification.read": "read",
  "POST /agent-api/preferences.get": "read",
  "POST /agent-api/preferences.update": "read",
  "POST /agent-api/shareLink.create": "shareLinks",
  "POST /agent-api/shareLink.list": "shareLinks",
  "POST /agent-api/shareLink.revoke": "shareLinks",
};

/**
 * Routes reachable without a session. Adding one is a security decision: mark it `@Public()` and
 * list it here.
 */
const PUBLIC_ROUTES = [
  "GET /.well-known/oauth-authorization-server",
  "GET /auth/config",
  "GET /auth/magic-link/verify",
  "GET /auth/oauth/:provider/callback",
  "GET /auth/oauth/:provider/start",
  "GET /auth/providers",
  "GET /health",
  "GET /health/time",
  "GET /oauth/authorize",
  "POST /agent-actions/:sessionId/comment.create",
  "POST /agent-actions/:sessionId/comment.markRead",
  "POST /agent-actions/:sessionId/comment.people",
  "POST /agent-actions/:sessionId/comment.react",
  "POST /agent-actions/:sessionId/comment.reopen",
  "POST /agent-actions/:sessionId/comment.reply",
  "POST /agent-actions/:sessionId/comment.resolve",
  "POST /agent-actions/:sessionId/comment.update",
  "POST /agent-actions/:sessionId/render",
  "POST /agent-actions/:sessionId/version.create",
  "POST /agent-actions/:sessionId/workshop.timer",
  "POST /agent-actions/:sessionId/workshop.vote",
  ...Object.keys(AGENT_ROUTES),
  ...Object.keys(SESSION_ROUTES),
  "POST /agent-uploads/:sessionId/confirm",
  "POST /agent-uploads/:sessionId/request",
  "POST /agent-uploads/:sessionId/urls",
  "POST /auth/logout",
  "POST /auth/magic-link",
  "POST /git/github/webhook",
  "POST /oauth/register",
  "POST /oauth/revoke",
  "POST /oauth/token",
  "POST /share-links/open",
];

const ID = "6f9619ff-8b86-4011-b42d-00c04fc96401";

function joinPath(...parts: (string | string[] | undefined)[]): string {
  const segments = parts
    .flatMap((part) => (Array.isArray(part) ? part : [part]))
    .flatMap((part) => (part ?? "").split("/"))
    .filter((segment) => segment !== "");
  return `/${segments.join("/")}`;
}

const isAuthGuard = (guard: unknown) => guard === AuthGuard || guard instanceof AuthGuard;

function hasGuard(matches: (guard: unknown) => boolean, ...targets: object[]): boolean {
  return targets.some((target) =>
    ((Reflect.getMetadata(GUARDS_METADATA, target) ?? []) as unknown[]).some(matches),
  );
}

/** Whether `AuthGuard` runs on every route (`APP_GUARD` provider or `useGlobalGuards`). */
function hasGlobalAuthGuard(app: INestApplication): boolean {
  const config = app.get(ApplicationConfig);
  const guards: CanActivate[] = [
    ...config.getGlobalGuards(),
    ...config.getGlobalRequestGuards().map((wrapper) => wrapper.instance),
  ];
  return guards.some(isAuthGuard);
}

/** Every route registered by a controller, read from the Nest metadata. */
function listRoutes(app: INestApplication): Route[] {
  const discovery = app.get(DiscoveryService);
  const scanner = app.get(MetadataScanner);
  const reflector = app.get(Reflector);
  const global = hasGlobalAuthGuard(app);
  const routes: Route[] = [];
  for (const wrapper of discovery.getControllers()) {
    const instance: unknown = wrapper.instance;
    const { metatype } = wrapper;
    if (typeof instance !== "object" || instance === null || !metatype) continue;
    const prototype = Object.getPrototypeOf(instance) as object;
    const prefix = Reflect.getMetadata(PATH_METADATA, metatype) as string | string[] | undefined;
    for (const name of scanner.getAllMethodNames(prototype)) {
      const handler = (prototype as Record<string, unknown>)[name];
      if (typeof handler !== "function") continue;
      const path = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
      if (path === undefined) continue;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod;
      const isPublic =
        reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC, [handler, metatype]) === true;
      routes.push({
        method: RequestMethod[method],
        path: joinPath(prefix, path),
        isPublic,
        guarded: global || hasGuard(isAuthGuard, handler, metatype),
        agentGuarded: hasGuard(
          (guard) => guard === AgentGuard || guard instanceof AgentGuard,
          handler,
          metatype,
        ),
        sessionGuarded: hasGuard(
          (guard) => guard === AgentSessionGuard || guard instanceof AgentSessionGuard,
          handler,
          metatype,
        ),
        agentScope: reflector.get(AgentScope, handler),
      });
    }
  }
  return routes;
}

type ExpressLayer = {
  route?: { path: unknown; methods: Record<string, boolean | undefined> };
  /** Set on a mounted router (`app.use(router)`), whose routes are served too. */
  handle?: { stack?: ExpressLayer[] };
};

/** Routes of a router stack, mounted routers included (their mount path is not resolved). */
function routesOf(stack: ExpressLayer[]): string[] {
  return stack.flatMap(({ route, handle }) => {
    if (handle?.stack) return routesOf(handle.stack);
    if (!route) return [];
    return Object.entries(route.methods)
      .filter(([, enabled]) => enabled === true)
      .map(
        ([method]) => `${method === "_all" ? "ALL" : method.toUpperCase()} ${String(route.path)}`,
      );
  });
}

/**
 * Every route the HTTP server actually serves, read from the Express router stack: catches a
 * route registered on the adapter directly or in a mounted router, which the Nest metadata does
 * not list.
 */
function listHttpRoutes(app: INestApplication): string[] {
  const express = app.getHttpAdapter().getInstance() as { router: { stack: ExpressLayer[] } };
  return routesOf(express.router.stack);
}

describe("route authentication coverage", () => {
  let app: INestApplication;
  let routes: Route[];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule, DiscoveryModule] })
      .overrideProvider(CONFIG)
      .useValue({
        API_PORT: 0,
        DATABASE_URL: "x",
        REDIS_URL: "x",
        LOG_LEVEL: "error",
        NODE_ENV: "test",
        WEB_URL: "http://localhost:5180",
        API_URL: "http://localhost:3101",
        MCP_URL: "http://localhost:3103",
        SESSION_COOKIE_SECURE: false,
      })
      .overrideProvider(DB)
      .useValue({})
      .overrideProvider(REDIS)
      .useValue({})
      .compile();
    const nest = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    // Same HTTP setup as main.ts, so the router stack is the one served in production.
    configureHttp(nest, moduleRef.get<Config>(CONFIG));
    app = nest;
    await app.init();
    routes = listRoutes(app);
  });

  afterAll(async () => {
    await app.close();
  });

  it("finds the routes of every controller", () => {
    expect(routes.length).toBeGreaterThan(PUBLIC_ROUTES.length);
    for (const [method, path] of [
      ["PATCH", "/projects/:id/star"],
      ["POST", "/projects/:id/git/sync"],
      ["GET", "/projects/:id/git/sync"],
      ["POST", "/projects/:id/exports"],
      ["GET", "/projects/:id/exports/options"],
      ["GET", "/projects/:id/exports/:jobId"],
    ]) {
      expect(routes).toContainEqual(
        expect.objectContaining({ method, path, isPublic: false, guarded: true }),
      );
    }
    expect(routes).toContainEqual(
      expect.objectContaining({
        method: "POST",
        path: "/projects/:id/pages/:sourceDocId/duplicate",
        isPublic: false,
        guarded: true,
      }),
    );
  });

  it("serves no HTTP route that the controller inventory does not list", () => {
    const served = listHttpRoutes(app);
    expect(served.length).toBeGreaterThanOrEqual(routes.length);
    const listed = new Set(routes.map((route) => `${route.method} ${route.path}`));
    expect(served.filter((route) => !listed.has(route))).toEqual([]);
  });

  it("detects a route registered on the adapter directly or in a mounted router", () => {
    const express = app.getHttpAdapter().getInstance() as {
      router: { stack: ExpressLayer[] };
    };
    const layer: ExpressLayer = { route: { path: "/backdoor", methods: { get: true } } };
    const mounted: ExpressLayer = {
      handle: { stack: [{ route: { path: "/nested", methods: { post: true } } }] },
    };
    express.router.stack.push(layer, mounted);
    try {
      const listed = new Set(routes.map((route) => `${route.method} ${route.path}`));
      expect(listHttpRoutes(app).filter((route) => !listed.has(route))).toEqual([
        "GET /backdoor",
        "POST /nested",
      ]);
    } finally {
      express.router.stack.splice(express.router.stack.indexOf(layer), 2);
    }
  });

  it("puts every route behind AuthGuard unless it is @Public", () => {
    const uncovered = routes
      .filter((route) => !route.guarded && !route.isPublic)
      .map((route) => `${route.method} ${route.path}`);
    expect(uncovered).toEqual([]);
  });

  it.each(["start", "callback"])("serves public GET /auth/oauth/oidc/%s", (action) => {
    expect(ProviderParam.parse("oidc")).toBe("oidc");
    expect(routes).toContainEqual(
      expect.objectContaining({
        method: "GET",
        path: `/auth/oauth/:provider/${action}`,
        isPublic: true,
      }),
    );
  });

  it("marks exactly the reviewed routes as public", () => {
    const listed = routes
      .filter((route) => route.isPublic)
      .map((route) => `${route.method} ${route.path}`)
      .sort();
    expect(listed).toEqual([...PUBLIC_ROUTES].sort());
  });

  it.each(Object.entries(AGENT_ROUTES))("requires AgentGuard on %s with scope %s", (key, scope) => {
    expect(routes.filter(({ method, path }) => `${method} ${path}` === key)).toMatchObject([
      { agentGuarded: true, agentScope: scope },
    ]);
  });

  it.each(Object.entries(SESSION_ROUTES))(
    "requires AgentSessionGuard on %s with scope %s",
    (key, scope) => {
      expect(routes.filter(({ method, path }) => `${method} ${path}` === key)).toMatchObject([
        { sessionGuarded: true, agentScope: scope },
      ]);
    },
  );

  it("refuses every other route without a session", async () => {
    await app.listen(0, "127.0.0.1");
    const base = await app.getUrl();
    const unguarded: string[] = [];
    for (const route of routes.filter((candidate) => !candidate.isPublic)) {
      const path = route.path.replace(/:[A-Za-z]+/g, ID);
      const res = await fetch(`${base}${path}`, { method: route.method });
      const body = (await res.json()) as { error?: { code?: string } };
      if (res.status !== 401 || body.error?.code !== "unauthenticated") {
        unguarded.push(`${route.method} ${route.path} -> ${res.status}`);
      }
    }
    expect(unguarded).toEqual([]);
  });
});
