import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  createComponent,
  createProjectDoc,
  projectDoc,
  newId,
  MAX_INITIAL_SOURCE,
} from "@virta/schema";
import { drizzle } from "drizzle-orm/pg-proxy";
import { expect, it, vi } from "vitest";
import { createBearerAuthenticate } from "../../auth";
import { AgentSessions } from "../../session/agent-session";
import { ToolRegistry } from "../registry";
import { registerComponentWrites } from "../write/component";
import { registerLibraryWrites } from "../write/library";
import { registerTokenWrites } from "../write/tokens";
import { componentPage, componentPaging, registerComponentTools } from "./component";
import { registerLibraryReads } from "./library";
import { registerTokenTools } from "./tokens";
import type { AgentSession } from "../../session/agent-session";
import type { Db } from "@virta/schema/db";
import type { LockRegistry } from "@virta/schema/lock-registry";
import type { McpCredential } from "@virta/schema/oauth";
import type { IncomingMessage } from "node:http";

const credential: McpCredential = {
  userId: randomUUID(),
  workspaceId: randomUUID(),
  role: "admin",
  kind: "api_token",
  scopes: ["read", "write"],
  credentialId: randomUUID(),
  clientName: "Studio",
};
async function setup(scopes = credential.scopes) {
  const request = vi.fn<typeof fetch>();
  const registry = new ToolRegistry();
  const api = { apiUrl: "https://api.example/", request };
  registerLibraryReads(registry, api);
  registerLibraryWrites(registry, api);
  const auth = createBearerAuthenticate({
    resource: "https://example/mcp",
    clientKey: () => "test",
    verifier: { verify: () => Promise.resolve({ ...credential, scopes }) },
  });
  const actor = await auth({ headers: { authorization: "Bearer test-only" } } as IncomingMessage);
  return { request, actor, registry };
}

const target = { projectId: randomUUID(), libraryId: randomUUID() };

it("forwards explicit null to follow publications and rejects a missing pin or extra workspace", async () => {
  const { request, actor, registry } = await setup();
  const version = { id: randomUUID(), number: 1 };
  const link = {
    libraryId: target.libraryId,
    name: "Acme",
    prefix: "acme",
    following: true,
    pinned: version,
    latest: { ...version, publishedAt: new Date().toISOString(), changelog: "" },
    componentPins: [],
    updates: 0,
  };
  request.mockResolvedValueOnce(Response.json(link));
  const input = { ...target, versionId: null };
  expect((await registry.call("library.pin", input, actor)).structuredContent).toEqual(link);
  expect(request.mock.calls[0]?.[0]).toBe("https://api.example/agent-api/library.pin");
  expect(JSON.parse(request.mock.calls[0]?.[1]?.body as string)).toEqual(input);
  expect((await registry.call("library.pin", target, actor)).structuredContent).toMatchObject({
    code: "validation",
  });
  expect(
    (await registry.call("library.list", { workspaceId: randomUUID() }, actor)).structuredContent,
  ).toMatchObject({ code: "validation" });
  expect(request).toHaveBeenCalledTimes(1);
});

it("requires write for previews and propagates copy conflicts", async () => {
  const { request, actor, registry } = await setup();
  const input = {
    ...target,
    versionId: randomUUID(),
    options: { prefix: "acme-local", name: "Local", replace: true },
  };
  expect(
    (
      await registry.call(
        "library.copy",
        { ...input, preview: true },
        { ...actor, scopes: ["read"] },
      )
    ).structuredContent,
  ).toMatchObject({ code: "forbidden" });
  expect(request).not.toHaveBeenCalled();
  const error = {
    code: "conflict",
    message: "Prefix already in use",
    details: { field: "prefix" },
  };
  request.mockResolvedValueOnce(Response.json({ error }, { status: 409 }));
  expect((await registry.call("library.copy", input, actor)).structuredContent).toEqual({
    code: error.code,
    message: error.message,
    field: "prefix",
  });
});

it("validates published component previews and refuses unexpected draft fields", async () => {
  const { request, actor, registry } = await setup();
  const source = {
    id: "0123456789ab",
    tag: "acme-card",
    name: "Card",
    props: [],
    slots: [],
    encapsulation: "light",
    template: "<div></div>",
    css: "",
    js: "",
  };
  const result = {
    updates: {
      following: false,
      pinned: null,
      latest: null,
      versions: [],
      changes: [
        {
          kind: "component",
          id: source.id,
          name: source.name,
          tag: source.tag,
          change: "added",
          before: null,
          after: source,
        },
      ],
    },
    usage: { instances: 1 },
  };
  request
    .mockResolvedValueOnce(Response.json(result))
    .mockResolvedValueOnce(Response.json({ ...result, draft: source }));
  expect((await registry.call("library.updates", target, actor)).structuredContent).toEqual(result);
  expect((await registry.call("library.updates", target, actor)).structuredContent).toMatchObject({
    code: "conflict",
  });
});

it("normalizes library prefixes before checking the length and reserved names", async () => {
  const { request, actor, registry } = await setup(["library"]);
  const create = (prefix: string) =>
    registry.call("library.create", { name: "Kit", prefix }, actor);
  expect((await create(" VIRTA ")).structuredContent).toMatchObject({ code: "validation" });
  request.mockResolvedValueOnce(Response.json({ libraryId: target.libraryId }));
  expect((await create("  " + "A".repeat(32) + "  ")).isError).toBeFalsy();
  expect(JSON.parse(request.mock.calls[0]?.[1]?.body as string)).toEqual({
    name: "Kit",
    prefix: "a".repeat(32),
  });
});

it("selects explicit draft and publish grants independently before forwarding", async () => {
  const { request, actor, registry } = await setup(["libraryPublish"]);
  const input = { libraryId: target.libraryId };
  const msg = (args: unknown) => ({
    method: "tools/call",
    params: { name: "library.get", arguments: args },
  });
  expect(registry.missingScope(msg(input), ["read"])).toBeNull();
  expect(registry.missingScope(msg({ ...input, draft: true }), ["read", "write"])).toBe("library");
  const author = { ...actor, scopes: ["library"] as const };
  expect((await registry.call("library.publish", input, author)).structuredContent).toMatchObject({
    code: "forbidden",
  });
  expect(
    (await registry.call("library.create", { name: "Kit", prefix: "virta" }, author))
      .structuredContent,
  ).toMatchObject({ code: "validation" });
  expect(request).not.toHaveBeenCalled();
  const published = { number: 1, versionId: randomUUID(), changes: [] };
  request.mockResolvedValueOnce(Response.json(published));
  expect((await registry.call("library.publish", input, actor)).structuredContent).toEqual(
    published,
  );
  expect(
    registry.list().find((tool) => tool.name === "library.publish")?.annotations?.openWorldHint,
  ).toBe(true);
});

it("rejects ambiguous targets and oversized initial drafts before opening a session", async () => {
  const { registry, request, actor } = await setup(["read", "library", "write"]);
  const db = {} as Db;
  registerComponentTools(registry, { db });
  registerComponentWrites(registry, { db, apiUrl: "https://api.example", request });
  for (const args of [{}, target]) {
    expect((await registry.call("component.list", args, actor)).structuredContent).toMatchObject({
      code: "validation",
    });
  }
  const args = {
    libraryId: target.libraryId,
    name: "Card",
    tag: "kit-card",
    sources: { css: "x".repeat(MAX_INITIAL_SOURCE + 1) },
  };
  expect(
    (await registry.call("library.addComponent", args, actor)).structuredContent,
  ).toMatchObject({ code: "validation" });
  const message = {
    method: "tools/call",
    params: { name: "component.update", arguments: { libraryId: target.libraryId } },
  };
  expect(registry.missingScope(message, ["write", "lock"])).toBe("library");
  expect(request).not.toHaveBeenCalled();
});

it("checks draft scope, workspace and membership before opening collab for reads or writes", async () => {
  const { actor } = await setup(["read", "write", "library"]);
  const sql = new DatabaseSync(":memory:");
  sql.exec(`
    CREATE TABLE users (id, name, email);
    CREATE TABLE libraries (id, workspace_id, scope, project_id, doc_id);
    CREATE TABLE workspace_members (workspace_id, user_id, role);
    CREATE TABLE project_members_override (project_id, user_id, role);
  `);
  const db = drizzle((query, params: (string | number)[]) => {
    const statement = sql.prepare(query.replace(/\$\d+/g, "?"));
    statement.setReturnArrays(true);
    return Promise.resolve({ rows: statement.all(...params) });
  }) as unknown as Db;
  const connect = vi.fn();
  const sessions = new AgentSessions({
    db,
    locks: {} as LockRegistry,
    redis: { exists: () => Promise.resolve(0) },
    redisPrefix: "test:",
    collab: { url: "ws://localhost", agentToken: "test" },
    connect,
  });
  const registry = new ToolRegistry({ sessions });
  registerComponentTools(registry, { db });
  registerTokenTools(registry);
  registerTokenWrites(registry, { db });
  try {
    sql.prepare("INSERT INTO users VALUES (?, 'Member', NULL)").run(actor.userId);
    const foreign = randomUUID();
    const member = sql.prepare("INSERT INTO workspace_members VALUES (?, ?, ?)");
    member.run(foreign, actor.userId, "admin");
    member.run(actor.workspaceId, actor.userId, "editor");
    const denied = async (libraryId: string, code: string, who = actor) => {
      const operation = { action: "collection.create", name: "Brand" };
      expect(
        (await registry.call("component.list", { libraryId }, who)).structuredContent,
      ).toMatchObject({ code });
      expect(
        (await registry.call("tokens.get", { libraryId }, who)).structuredContent,
      ).toMatchObject({ code });
      expect(
        (await registry.call("tokens.update", { libraryId, operation }, who)).structuredContent,
      ).toMatchObject({ code });
    };
    const insert = sql.prepare("INSERT INTO libraries VALUES (?, ?, ?, ?, ?)");
    const privateId = randomUUID(),
      foreignId = randomUUID(),
      sharedId = randomUUID();
    insert.run(privateId, actor.workspaceId, "project", randomUUID(), randomUUID());
    insert.run(foreignId, foreign, "workspace", null, randomUUID());
    insert.run(sharedId, actor.workspaceId, "workspace", null, randomUUID());
    await denied(privateId, "not_found");
    await denied(foreignId, "forbidden");
    await denied(sharedId, "forbidden", { ...actor, scopes: ["read", "write", "libraryPublish"] });
    sql
      .prepare("UPDATE workspace_members SET role='viewer' WHERE workspace_id=?")
      .run(actor.workspaceId);
    await denied(sharedId, "forbidden");
    expect(connect).not.toHaveBeenCalled();
  } finally {
    await sessions.closeAll();
    sql.close();
  }
});

it("lists every axis value alongside the existing variant names for a library draft", async () => {
  const doc = createProjectDoc(
    {
      libraryPrefix: "kit",
      settings: {
        breakpoints: [{ id: "desktop", name: "Desktop", width: 1280 }],
        defaultBreakpointId: "desktop",
        visualEditor: { writeTailwind: false },
      },
    },
    "system",
  );
  const project = projectDoc(doc);
  const variants = [
    { name: "tone", values: ["primary", "inverse"] },
    { name: "size", values: ["sm", "lg"] },
  ];
  const result = createComponent(
    project,
    { id: newId<"ComponentId">(), tag: "kit-card", name: "Card", variants },
    {},
    "system",
  );
  expect(result.ok).toBe(true);
  const session = {
    libraryId: target.libraryId,
    project: () => Promise.resolve(project),
  } as unknown as AgentSession;
  const page = componentPaging(target.libraryId, {}, { limit: 10 });
  expect(await componentPage({} as Db, session, page, {})).toMatchObject({
    components: [
      {
        tag: "kit-card",
        library: { kind: "draft", id: target.libraryId },
        variants: ["tone", "size"],
        variantAxes: variants,
      },
    ],
  });
  doc.destroy();
});

it("reads a published diff through library.get without needing draft scope", async () => {
  const { request, actor, registry } = await setup(["read"]);
  const input = { libraryId: target.libraryId, versionId: randomUUID() };
  const result = {
    id: target.libraryId,
    name: "Kit",
    prefix: "kit",
    createdAt: new Date().toISOString(),
    latestVersion: 2,
    hasDraftChanges: null,
    linkedProjects: 0,
    versionChanges: {
      base: 1,
      changes: [{ kind: "component", id: "a", name: "Card", tag: "kit-card", change: "changed" }],
    },
  };
  request.mockResolvedValueOnce(Response.json(result));
  expect((await registry.call("library.get", input, actor)).structuredContent).toEqual(result);
  expect(JSON.parse(request.mock.calls[0]?.[1]?.body as string)).toEqual(input);
});
