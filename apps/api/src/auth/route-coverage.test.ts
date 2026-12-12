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
import { AppModule } from "../app.module";
import { configureHttp } from "../common/http";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { REDIS } from "../redis/redis.module";
import { AuthGuard } from "./auth.guard";
import { IS_PUBLIC } from "./public.decorator";
import type { NestExpressApplication } from "@nestjs/platform-express";

type Route = { method: string; path: string; isPublic: boolean; guarded: boolean };

/**
 * Routes reachable without a session. Adding one is a security decision: mark it `@Public()` and
 * list it here.
 */
const PUBLIC_ROUTES = [
  "GET /.well-known/oauth-authorization-server",
  "GET /auth/magic-link/verify",
  "GET /auth/oauth/:provider/callback",
  "GET /auth/oauth/:provider/start",
  "GET /auth/providers",
  "GET /health",
  "GET /health/time",
  "GET /oauth/authorize",
  "POST /agent-actions/:sessionId/comment.create",
  "POST /agent-actions/:sessionId/comment.reply",
  "POST /agent-actions/:sessionId/comment.resolve",
  "POST /agent-actions/:sessionId/render",
  "POST /agent-actions/:sessionId/version.create",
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

/** Whether `AuthGuard` is bound with `@UseGuards` on the handler or its controller. */
function hasAuthGuard(...targets: object[]): boolean {
  return targets.some((target) =>
    ((Reflect.getMetadata(GUARDS_METADATA, target) ?? []) as unknown[]).some(isAuthGuard),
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
        guarded: global || hasAuthGuard(handler, metatype),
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
      ["POST", "/projects/:id/git/sync"],
      ["GET", "/projects/:id/git/sync"],
      ["POST", "/projects/:id/exports"],
      ["GET", "/projects/:id/exports/options"],
      ["GET", "/projects/:id/exports/:jobId"],
    ]) {
      expect(routes).toContainEqual({ method, path, isPublic: false, guarded: true });
    }
    expect(routes).toContainEqual({
      method: "POST",
      path: "/projects/:id/pages/:sourceDocId/duplicate",
      isPublic: false,
      guarded: true,
    });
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

  it("marks exactly the reviewed routes as public", () => {
    const listed = routes
      .filter((route) => route.isPublic)
      .map((route) => `${route.method} ${route.path}`)
      .sort();
    expect(listed).toEqual([...PUBLIC_ROUTES].sort());
  });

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
