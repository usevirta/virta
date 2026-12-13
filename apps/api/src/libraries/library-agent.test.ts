import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Test } from "@nestjs/testing";
import {
  agentOutputs,
  componentSourceDocId,
  createProjectDoc,
  createComponent,
  newId,
  projectDoc,
  readComponent,
} from "@virta/schema";
import {
  docs,
  libraries as libraryTable,
  workspaceMembers,
  users,
  loadDocState,
  libraryVersions,
  projectLibraryComponentPins,
} from "@virta/schema/db";
import { ConflictError } from "@virta/schema/errors";
import { PgDialect } from "drizzle-orm/pg-core";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";
import { AgentGuard } from "../agent-api/agent.guard";
import { AgentLibraryController } from "../agent-api/library.controller";
import { AssetUrlsService } from "../assets/asset-urls.service";
import { AuditService } from "../audit/audit.service";
import { DocFlushService } from "../collab/doc-flush.service";
import { ComponentsService } from "../components/components.service";
import { DB } from "../db/db.module";
import { DEFAULT_PROJECT_SETTINGS, ProjectsService } from "../projects/projects.service";
import { REDIS } from "../redis/redis.module";
import { CopyService } from "./copy.service";
import { InstanceRewriteService, rewriteInstances } from "./instance-rewrite.service";
import { LibrariesService } from "./libraries.service";
import { LibraryContentService } from "./library-content";
import { LinksController } from "./links.controller";
import { LinksService } from "./links.service";
import { PublishService } from "./publish.service";
import type { McpCredential } from "@virta/schema/oauth";
import type { SQL } from "drizzle-orm";

vi.mock("@virta/schema/db", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loadDocState: vi.fn(),
  storedBytes: () => 0,
}));
vi.mock("@virta/schema/lock-registry", () => ({
  LockRegistry: class {
    acquire() {
      return { token: "token" };
    }
    heartbeat() {}
    release() {}
  },
}));

const agent: McpCredential = {
  userId: randomUUID(),
  workspaceId: randomUUID(),
  credentialId: randomUUID(),
  kind: "api_token",
  clientName: "Studio",
  role: "editor",
  scopes: ["read", "write"],
};
const { workspaceId, userId } = agent;
const projectId = randomUUID(),
  libraryId = randomUUID(),
  versionId = randomUUID();
const foreignVersionId = randomUUID();
const latest = {
  id: randomUUID(),
  number: 2,
  changelog: "",
  publishedAt: new Date().toISOString(),
};

const rootDocId = randomUUID();
const componentId = newId<"ComponentId">();
const sourceId = componentSourceDocId(rootDocId, componentId);

function release(tag: string) {
  return {
    components: new Map([[componentId, { component: { tag, props: [] } }]]),
    tokens: {},
    iconSets: {},
    state: { components: new Map(), tokens: new Map() },
  };
}

async function setup(authoring = false) {
  const membership = { role: "editor" };
  const library = { id: libraryId, workspaceId, scope: "workspace", docId: rootDocId };
  const saveVersion = vi.fn();
  const update = vi.fn<(value: unknown) => void>(),
    remove = vi.fn<(table: unknown) => void>(),
    record = vi.fn();
  const tx = {
    select: () => ({
      from: (table: unknown) => ({
        where: (where: SQL) => {
          if (table === workspaceMembers) return [membership];
          if (table === libraryTable) return Object.assign([library], { for: () => [library] });
          if (table === users) return [{ name: "Editor" }];
          if (table === docs) {
            const sources = [{ id: sourceId, kind: "component" }];
            return Object.assign(sources, { orderBy: () => sources });
          }
          if (table !== libraryVersions)
            return Object.assign([{ libraryId }], { for: () => [{ libraryId }] });
          const { params } = new PgDialect().sqlToQuery(where);
          if (authoring && params.length === 1) return { orderBy: () => ({ limit: () => [] }) };
          const releases = [
            { id: versionId, libraryId, number: 1 },
            { id: foreignVersionId, libraryId: "other", number: 3 },
          ];
          if (authoring)
            return [...releases, { id: latest.id, libraryId, number: 2 }].filter(
              (row) =>
                row.libraryId === params[0] && (row.number === params[1] || row.id === params[1]),
            );
          return releases.filter(
            (row) => row.id === params[0] && (params.length === 1 || row.libraryId === params[1]),
          );
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: (values: unknown) => {
        if (table === libraryVersions) saveVersion(values);
        return { returning: () => [{ id: randomUUID(), publishedAt: new Date() }] };
      },
    }),
    update: () => ({ set: (values: unknown) => ({ where: () => update(values) }) }),
    delete: (table: unknown) => ({ where: () => remove(table) }),
  };
  const db = { ...tx, transaction: (run: (tx: unknown) => unknown) => run(tx) };
  const projects = {
    resolve: vi.fn().mockResolvedValue({ rootDocId, role: "editor", project: { workspaceId } }),
    list: vi.fn().mockResolvedValue([
      { id: projectId, workspaceId, role: "viewer" },
      { id: randomUUID(), workspaceId: randomUUID(), role: "admin" },
    ]),
  };
  const row = {
    id: libraryId,
    workspaceId,
    role: "editor",
    name: "Acme",
    prefix: "acme",
    docId: randomUUID(),
    latestVersion: 2,
    linkedProjects: 1,
    createdAt: latest.publishedAt,
  };
  const libraries = {
    resolve: vi.fn().mockResolvedValue({ library: row, role: "editor" }),
    list: vi.fn().mockResolvedValue([row]),
    get: vi.fn().mockResolvedValue(row),
  };
  const content = {
    links: () => [{ libraryId, name: "Acme", prefix: "acme", pinnedVersionId: versionId }],
    latest: () => latest,
    componentPins: () => [],
    effective: vi.fn().mockResolvedValue(release("acme-card")),
    content: (id: string) => release(id === latest.id ? "acme-panel" : "acme-card"),
    load: () => release("acme-card"),
  };
  const publish = { changes: vi.fn().mockResolvedValue({ base: 2, changes: [] }) };
  const module = await Test.createTestingModule({
    providers: [
      AgentLibraryController,
      LinksService,
      { provide: DB, useValue: db },
      { provide: ProjectsService, useValue: projects },
      authoring ? LibrariesService : { provide: LibrariesService, useValue: libraries },
      { provide: LibraryContentService, useValue: content },
      { provide: AuditService, useValue: { record } },
      ComponentsService,
      InstanceRewriteService,
      CopyService,
      LinksController,
      { provide: REDIS, useValue: {} },
      { provide: AssetUrlsService, useValue: {} },
      { provide: DocFlushService, useValue: { flush: vi.fn() } },
      authoring ? PublishService : { provide: PublishService, useValue: publish },
    ],
  })
    .overrideGuard(AgentGuard)
    .useValue({})
    .compile();
  const root = createProjectDoc(
    { settings: DEFAULT_PROJECT_SETTINGS, libraryPrefix: "local" },
    "system",
  );
  const source = new Y.Doc();
  vi.mocked(loadDocState).mockImplementation((_, id) =>
    Promise.resolve({
      kind: id === rootDocId ? "project" : "component",
      schemaVersion: 1,
      checkpoint: Y.encodeStateAsUpdate(id === rootDocId ? root : source),
      checkpointUptoUpdateId: 0n,
      updates: [],
      lastUpdateId: 0n,
    }),
  );
  const rewrites = module.get(InstanceRewriteService);
  const persist = vi.spyOn(rewrites, "persist").mockImplementation((_, id, __, update) => {
    Y.applyUpdate(id === rootDocId ? root : source, update);
    return Promise.resolve();
  });
  return {
    root,
    library,
    membership,
    saveVersion,
    source,
    persist,
    content,
    rewrites,
    web: module.get(LinksController),
    links: module.get(LinksService),
    controller: module.get(AgentLibraryController),
    publishing: module.get(PublishService),
    projects,
    libraries,
    publish,
    copies: module.get(CopyService),
    update,
    remove,
    record,
  };
}

it.each([
  [{ libraryId }, "local-card: added"],
  [{ libraryId, notes: "" }, ""],
  [{ libraryId, notes: "Initial" }, "Initial"],
] as const)("publishes the expected changelog for %j", async (input, changelog) => {
  const { root, controller, saveVersion } = await setup(true);
  expect(
    createComponent(
      projectDoc(root),
      { id: componentId, name: "Card", tag: "local-card", slots: [] },
      {},
      "user",
    ).ok,
  ).toBe(true);
  await controller.publishLibrary({ ...agent, scopes: ["libraryPublish"] }, input);
  expect(saveVersion).toHaveBeenCalledWith(expect.objectContaining({ changelog }));
});

it("checks workspace, library scope and the current web editor role before publishing or editing", async () => {
  const { controller, library, membership, saveVersion, update } = await setup(true);
  const author = { ...agent, scopes: ["library", "libraryPublish"] } satisfies McpCredential;
  const publish = () => controller.publishLibrary(author, { libraryId });
  await expect(publish()).rejects.toMatchObject({ code: "conflict" });
  for (const [scope, workspace, role] of [
    ["workspace", workspaceId, "viewer"],
    ["project", workspaceId, "editor"],
    ["workspace", randomUUID(), "admin"],
  ] as const) {
    membership.role = role;
    library.scope = scope;
    library.workspaceId = workspace;
    await expect(publish()).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      controller.updateLibrary(author, { libraryId, name: "Kit" }),
    ).rejects.toMatchObject({ code: "forbidden" });
  }
  expect(saveVersion).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
});

it("filters linked project counts and withholds draft metadata and sources", async () => {
  const { controller, libraries, publish } = await setup();
  const result = await controller.list(agent, {});
  expect(libraries.list).toHaveBeenCalledWith(workspaceId, userId, [projectId]);
  expect(agentOutputs["library.list"].parse(result)).toEqual({
    libraries: [
      { id: libraryId, name: "Acme", latestVersion: 2, linkedProjects: 1, hasDraftChanges: null },
    ],
  });
  await expect(controller.get(agent, { libraryId, include: ["changes"] })).rejects.toMatchObject({
    code: "forbidden",
  });
  expect(publish.changes).not.toHaveBeenCalled();
  const scoped = { ...agent, scopes: ["read", "library"] } satisfies McpCredential;
  expect(await controller.get(scoped, { libraryId, include: ["changes"] })).toMatchObject({
    hasDraftChanges: false,
    changes: { base: 2 },
  });
  libraries.get.mockResolvedValue({ workspaceId, role: "viewer" });
  await expect(controller.get(scoped, { libraryId, include: ["changes"] })).rejects.toMatchObject({
    code: "forbidden",
  });
});

it("checks project overrides and both workspace boundaries before writes", async () => {
  const { controller, projects, libraries } = await setup();
  const input = { projectId, libraryId };
  projects.resolve
    .mockResolvedValueOnce({ project: { workspaceId }, role: "viewer" })
    .mockResolvedValueOnce({ project: { workspaceId: randomUUID() }, role: "admin" });
  libraries.resolve.mockResolvedValue({ library: { workspaceId: randomUUID() }, role: "admin" });
  for (let i = 0; i < 3; i++)
    await expect(controller.link(agent, input)).rejects.toMatchObject({ code: "forbidden" });
  expect(libraries.resolve).toHaveBeenCalledTimes(1);
});

it("rejects foreign versions, pins an owned release and clears component overrides when following", async () => {
  const { controller, update, remove, record, rewrites } = await setup();
  const rewrite = vi.spyOn(rewrites, "rewrite");
  const input = { projectId, libraryId };
  await expect(
    controller.pin(agent, { ...input, versionId: foreignVersionId }),
  ).rejects.toMatchObject({
    code: "not_found",
  });
  expect(update).not.toHaveBeenCalled();
  expect(await controller.pin(agent, { ...input, versionId })).toMatchObject({
    following: false,
    pinned: { id: versionId, number: 1 },
  });
  expect(rewrite).not.toHaveBeenCalled();
  expect(await controller.pin(agent, { ...input, versionId: null })).toMatchObject({
    following: true,
    pinned: { id: latest.id, number: 2 },
  });
  expect(update.mock.calls).toEqual([
    [{ pinnedVersionId: versionId }],
    [{ pinnedVersionId: null }],
  ]);
  expect(remove).toHaveBeenLastCalledWith(projectLibraryComponentPins);
  expect(record.mock.calls[1]?.[0]).toMatchObject({ actorKind: "agent", actorId: userId });
});

it("rewrites an overridden tag on web pin and restores the latest tag on agent unpin", async () => {
  const { controller, web, root, source, content, persist, links, copies, rewrites } =
    await setup();
  const markup = (tag: string) => `<${tag} title="acme-panel"></${tag}><!-- <acme-panel> -->`;
  expect(
    createComponent(
      projectDoc(root),
      {
        id: componentId,
        name: "Wrapper",
        tag: "local-wrapper",
        slots: [
          { name: "body", default: markup("acme-panel") },
          { name: "other", default: "Keep" },
        ],
      },
      {},
      "user",
    ).ok,
  ).toBe(true);
  source.getText("template").insert(0, markup("acme-panel"));
  const slots = () =>
    readComponent(projectDoc(root), componentId)?.slots.map((slot) => slot.default);
  const rewrite = vi.spyOn(rewrites, "rewrite");
  content.effective.mockResolvedValueOnce(release("acme-panel"));
  await web.pin(projectId, libraryId, { versionId }, userId);
  expect(slots()).toEqual([markup("acme-card"), "Keep"]);
  expect(source.getText("template").toJSON()).toBe(markup("acme-card"));
  expect(await rewrite.mock.results[0]?.value).toBe(2);
  expect(await links.usage(projectId, userId, libraryId)).toEqual({ instances: 2 });
  expect(await copies.preview(projectId, libraryId, versionId, userId)).toMatchObject({
    instances: 2,
  });

  await controller.pin(agent, { projectId, libraryId, versionId: null });
  expect(slots()).toEqual([markup("acme-panel"), "Keep"]);
  expect(source.getText("template").toJSON()).toBe(markup("acme-panel"));
  expect(persist.mock.calls.map(([, docId, , , kind]) => [docId, kind])).toEqual([
    [sourceId, "user"],
    [rootDocId, "user"],
    [sourceId, "agent"],
    [rootDocId, "agent"],
  ]);
});

it("previews without copying and preserves prefix conflicts on execution", async () => {
  const { controller, copies } = await setup();
  const copy = vi
    .spyOn(copies, "copy")
    .mockRejectedValue(new ConflictError("Prefix already in use", { field: "prefix" }));
  const input = {
    projectId,
    libraryId,
    versionId,
    options: { prefix: "acme-local", name: "Local", replace: true },
  };
  expect(await controller.copy(agent, { ...input, preview: true })).toMatchObject({
    copied: null,
    replacedInstances: 0,
    preview: { instances: 0 },
  });
  expect(copy).not.toHaveBeenCalled();
  await expect(controller.copy(agent, input)).rejects.toMatchObject({
    code: "conflict",
    details: { field: "prefix" },
  });
});

it("rewrites nested instances once each and refuses partial replacements", () => {
  const html = new Y.Doc().getText("html");
  const source =
    '<acme-card data-vid="12345678"><acme-button></acme-button></acme-card><!-- <acme-card> -->';
  html.insert(0, source);
  const tags = new Map([
    ["acme-card", "local-card"],
    ["acme-button", ""],
  ]);
  expect(() => rewriteInstances(html, tags, "agent")).toThrow(ConflictError);
  expect(html.toJSON()).toBe(source);
  tags.set("acme-button", "local-action");
  expect(rewriteInstances(html, tags, "agent")).toBe(2);
  expect(html.toJSON()).toBe(
    '<local-card data-vid="12345678"><local-action></local-action></local-card><!-- <acme-card> -->',
  );
});

it("compares a publication to its predecessor for viewers and refuses a foreign version before reading its content", async () => {
  const { publishing, membership, content } = await setup(true);
  membership.role = "viewer";
  const load = vi.spyOn(content, "content").mockImplementation((id) => {
    const published = release("acme-card");
    published.state.components.set(componentId, { name: "Card", tag: "acme-card", content: id });
    return published;
  });
  await expect(
    publishing.versionChanges(libraryId, foreignVersionId, userId),
  ).rejects.toMatchObject({ code: "not_found" });
  expect(load).not.toHaveBeenCalled();
  expect(await publishing.versionChanges(libraryId, versionId, userId)).toMatchObject({
    base: null,
    changes: [{ change: "added", tag: "acme-card" }],
  });
  expect(await publishing.versionChanges(libraryId, latest.id, userId)).toMatchObject({
    base: 1,
    changes: [{ change: "changed", tag: "acme-card" }],
  });
});
